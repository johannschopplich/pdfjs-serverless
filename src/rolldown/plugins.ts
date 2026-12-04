import type { OutputBundle, OutputChunk, Plugin } from 'rolldown'
import { cp, readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { viewerExports } from './viewer-exports'

// PDF.js' built-in `NodeCanvasFactory` requires `@napi-rs/canvas`, which is
// not available in serverless environments. Bridge the require to a module
// provided through a well-known global symbol, so consumers can opt into
// rendering with an API-compatible canvas implementation; without one, keep
// the descriptive error.
const canvasMock = `
new Proxy({}, {
  get(target, prop) {
    const canvasModule = globalThis[Symbol.for("pdfjs-serverless.canvasModule")]
    if (canvasModule)
      return canvasModule[prop]
    return () => {
      throw new Error("@napi-rs/canvas is not available in this environment")
    }
  },
})
`.trim()

// Rendering instantiates `DOMMatrix` and `Path2D`, which serverless runtimes lack.
const canvasModuleConstructor = (name: string) =>
  `(globalThis[Symbol.for("pdfjs-serverless.canvasModule")]?.${name} ?? ${name})`

// Resolved through the `imports` field of `package.json`, so the consumer's
// bundler or runtime picks the decoder variant by condition.
export const decodersModuleSpecifier = '#pdfjs-decoders'

// `pdfjs-serverless/image-decoders` registers the decoders under a well-known
// global symbol, so a bundle that only extracts text leaves them out. Without
// them, PDF.js skips the image.
const loadImageDecoder = `(globalThis[Symbol.for("pdfjs-serverless.loadImageDecoder")] ?? (fileName => { throw new Error(\`Import "pdfjs-serverless/image-decoders" to decode CCITT, JBIG2, and JPEG 2000 images (\${fileName})\`) }))`

// Anchors match verbatim, so multi-line anchors carry the exact indentation of
// the PDF.js source.
const patches: Record<string, string> = {
  // Take the Node.js code paths wherever `window` is missing.
  'const isNodeJS = typeof': 'const isNodeJS = typeof window === "undefined" // typeof',
  // Take the inlined worker from its global instead of importing it at runtime.
  'await import(\n      /*webpackIgnore: true*/\n      /*@vite-ignore*/\n      this.workerSrc)':
    'globalThis.pdfjsWorker',
  // Force setting up fake PDF.js worker.
  '#isWorkerDisabled = false': '#isWorkerDisabled = true',
  // Load the image decoders and their JS fallbacks through the registered
  // loader instead of `wasmUrl`.
  /* eslint-disable no-template-curly-in-string -- The anchors match template literals in the PDF.js source. */
  'if (WasmImage.#useWorkerFetch) {\n        this.#buffer = await fetchBinaryData(`${WasmImage.#wasmUrl}${this._filename}`);\n      } else {\n        this.#buffer = await WasmImage.#getHandler().sendWithPromise("FetchBinaryData", {\n          kind: "wasmUrl",\n          filename: this._filename\n        });\n      }': `this.#buffer = await ${loadImageDecoder}(this._filename);`,
  'await import(\n    /*webpackIgnore: true*/\n    /*@vite-ignore*/\n    `${WasmImage.#wasmUrl}${this._noWasmFilename}`)': `{ default: await ${loadImageDecoder}(this._noWasmFilename) }`,
  /* eslint-enable no-template-curly-in-string */
  // Forget a decoder that failed to load while no loader was registered at the
  // attempt's start, so images decoded after registration don't wait for the
  // next `cleanup` to get it. A newer module promise, or a failure from a loader
  // registered before the attempt, stays cached.
  'this.#modulePromise = Promise.race([promise, ImageDecoder({\n        warn: warn,\n        instantiateWasm: this.#instantiateWasm.bind(this, resolve)\n      })]);': `{ const hasLoader = Boolean(globalThis[Symbol.for("pdfjs-serverless.loadImageDecoder")]); const modulePromise = Promise.race([promise, ImageDecoder({ warn, instantiateWasm: this.#instantiateWasm.bind(this, resolve) })]).then(module => { if (!module && !hasLoader && this.#modulePromise === modulePromise) this.#modulePromise = null; return module; }); this.#modulePromise = modulePromise; }`,
  // Where the runtime forbids compiling WASM, as workerd does, PDF.js would warn
  // once per image decoder before falling back to its JS decoders. The probe
  // compiles the smallest valid module: the magic number and version 1.
  'const useWasm = src.useWasm !== false;':
    'const useWasm = src.useWasm !== false && (() => { try { new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00])); return true } catch { return false } })();',
  'require("@napi-rs/canvas")': canvasMock,
  'new DOMMatrix(': `new ${canvasModuleConstructor('DOMMatrix')}(`,
  'new Path2D(': `new ${canvasModuleConstructor('Path2D')}(`,
  'warn("Please use the `legacy` build in Node.js environments.")': '',
  // Route the `Uint8Array` method calls to the ponyfills `routeToPonyfills` injects.
  'data.toBase64()': 'pdfjsServerlessToBase64(data)',
  '[hashOriginal.toHex(), hashModified?.toHex() ?? null]':
    '[pdfjsServerlessToHex(hashOriginal), hashModified ? pdfjsServerlessToHex(hashModified) : null]',
}

// Each edit cuts a tie that keeps the viewer layers in the bundle after their
// exports are gone. The static fields hold side effects Rolldown cannot prove
// pure; their stubs are safe only because `dropViewer` asserts their classes
// are dropped.
const viewerEdits: [pattern: RegExp, replacement: string][] = [
  // Exposes a highlight drawer to PDF.js' own tests.
  [/^\{\n {2}globalThis\._pdfjsTestingUtils = \{[^}]*\};\n\}\n/m, ''],
  // Clears the caches of text layers no one can create.
  [/TextLayer\.cleanup\(\);/g, ''],
  // Only the editor UI manager puts editors into the annotation storage.
  [/\b[\w.]+ instanceof AnnotationEditor\b/g, 'false'],
  [/static _colorManager = new ColorManager\(\);/, 'static _colorManager = null;'],
  [/static #editorTypes = new Map\(\[[^\]]*\]\.map\([^;]*\);/, 'static #editorTypes = null;'],
  [/static _editorType = AnnotationEditorType\.\w+;/g, 'static _editorType = null;'],
  [/static #neighborIdToIndex = new Int32Array\([^)]*\);/, 'static #neighborIdToIndex = null;'],
]

// `keepNames` keeps every class and function name, whether the minifier emits a
// declaration or an assignment. `AnnotationEditor` is the base class whose
// static field the edits stub.
const VIEWER_NAME_PATTERN = new RegExp(
  `\\b(${[...viewerExports, 'AnnotationEditor'].join('|')})\\b`,
)

const ponyfillsPath = fileURLToPath(new URL('../ponyfills.mjs', import.meta.url))

const ponyfillInjections: Record<string, [string, string]> = {
  'Math.sumPrecise': [ponyfillsPath, 'sumPrecise'],
  'Uint8Array.fromBase64': [ponyfillsPath, 'fromBase64'],
  pdfjsServerlessToBase64: [ponyfillsPath, 'toBase64'],
  pdfjsServerlessToHex: [ponyfillsPath, 'toHex'],
}

const ponyfilledStatics = Object.keys(ponyfillInjections)
  .filter((key) => key.includes('.'))
  .map((key) => key.replaceAll('.', '\\.'))
const ponyfilledMethods = Object.entries(ponyfillInjections)
  .filter(([key]) => !key.includes('.'))
  .map(([, [, exportName]]) => exportName)
const UNROUTED_BUILTIN_PATTERN = new RegExp(
  `\\.(${ponyfilledMethods.join('|')})\\b|\\b(${ponyfilledStatics.join('|')})\\b`,
)

/**
 * Applies the PDF.js source patches as raw literal substitutions and asserts
 * that every anchor matched at least once. A missed anchor means the upstream
 * PDF.js source drifted, so the build fails loudly instead of silently
 * shipping an unpatched bundle.
 */
export function patchPDFJSSource(): Plugin {
  const hitCounts = new Map<string, number>(Object.keys(patches).map((anchor) => [anchor, 0]))

  return {
    name: 'pdfjs-serverless:patch-source',
    transform(code) {
      let patched = code
      let hasChanged = false

      for (const [anchor, replacement] of Object.entries(patches)) {
        const occurrences = code.split(anchor).length - 1
        if (occurrences === 0) continue

        hitCounts.set(anchor, hitCounts.get(anchor)! + occurrences)
        patched = patched.replaceAll(anchor, replacement)
        hasChanged = true
      }

      return hasChanged ? { code: patched, map: null } : null
    },
    buildEnd() {
      const missedAnchors = [...hitCounts]
        .filter(([, count]) => count === 0)
        .map(([anchor]) => anchor)

      if (missedAnchors.length > 0) {
        throw new Error(
          `[pdfjs-serverless] The following source anchors never matched, ` +
            `so the PDF.js source has likely drifted:\n${missedAnchors
              .map((anchor) => `  - ${JSON.stringify(anchor)}`)
              .join('\n')}`,
        )
      }
    },
  }
}

/**
 * Points PDF.js' calls to built-ins that not every runtime has at the
 * ponyfills in `ponyfills.mjs`. Static members are injected wherever they
 * appear, method calls are rewritten by the source patches, and a leftover
 * member access fails the build.
 */
export function routeToPonyfills(): Plugin {
  return {
    name: 'pdfjs-serverless:route-to-ponyfills',
    options(inputOptions) {
      return {
        ...inputOptions,
        transform: {
          ...inputOptions.transform,
          inject: {
            ...inputOptions.transform?.inject,
            ...ponyfillInjections,
          },
        },
      }
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue

        const match = UNROUTED_BUILTIN_PATTERN.exec(output.code)
        if (match) {
          const excerpt = output.code.slice(Math.max(0, match.index - 80), match.index + 80)
          throw new Error(
            `[pdfjs-serverless] ${output.fileName} still references \`${match[1] ?? match[2]}\`, so PDF.js has ` +
              `likely added a call site no patch or injection routes to \`ponyfills.mjs\`:\n  ${excerpt}`,
          )
        }
      }
    },
  }
}

export function dropViewer(): Plugin {
  let hasDroppedViewer = false

  return {
    name: 'pdfjs-serverless:drop-viewer',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/pdfjs-dist/build/pdf.mjs')) return null

      let patched = withoutViewerNames(code)
      for (const [pattern, replacement] of viewerEdits) {
        const nextPatched = patched.replace(pattern, replacement)
        if (nextPatched === patched) {
          throw new Error(
            `[pdfjs-serverless] The viewer anchor ${pattern} never matched, ` +
              `so the PDF.js source has likely drifted.`,
          )
        }
        patched = nextPatched
      }

      hasDroppedViewer = true
      return { code: patched, map: null }
    },
    // Throwing after an earlier error would replace it.
    buildEnd(error) {
      if (!error && !hasDroppedViewer)
        throw new Error(
          `[pdfjs-serverless] No \`pdfjs-dist/build/pdf.mjs\` to drop the viewer from.`,
        )
    },
    generateBundle(_options, bundle) {
      const match = VIEWER_NAME_PATTERN.exec(findEntryChunk(bundle).code)
      if (match) {
        throw new Error(
          `[pdfjs-serverless] The bundle still holds the viewer's \`${match[1]}\`, ` +
            `so PDF.js has likely added a tie to its viewer layers that \`viewerEdits\` does not cut.`,
        )
      }
    },
  }
}

/**
 * Asserts that the modules patching the runtime are bundled and evaluated
 * before the first PDF.js module. They export nothing, so tree-shaking drops
 * them as soon as the side-effect rule stops matching, and their position in
 * the entry file is a convention nothing else enforces. Either failure leaves
 * PDF.js reaching for globals that are not there, so the build fails loudly
 * instead.
 */
export function assertRuntimePatchesFirst(): Plugin {
  const runtimePatches = ['mocks.mjs', 'polyfills.mjs']

  return {
    name: 'pdfjs-serverless:assert-runtime-patches-first',
    generateBundle(_options, bundle) {
      // Rolldown lists a chunk's modules in evaluation order, and the chunks
      // a chunk imports statically evaluate before it. The lazy decoder chunks
      // hold `pdfjs-dist` modules too, but never evaluate eagerly.
      const moduleIds = collectStaticChunks(findEntryChunk(bundle), bundle)
        .flatMap((chunk) => chunk.moduleIds)
        .map((id) => id.replaceAll('\\', '/'))
      const firstPDFJSIndex = moduleIds.findIndex((id) => id.includes('/pdfjs-dist/'))

      for (const filename of runtimePatches) {
        const index = moduleIds.findIndex((id) => id.endsWith(`/src/${filename}`))

        if (index === -1) {
          throw new Error(
            `[pdfjs-serverless] ${filename} was tree-shaken out of the bundle, ` +
              `so PDF.js runs against an unpatched runtime.`,
          )
        }

        if (firstPDFJSIndex !== -1 && index > firstPDFJSIndex) {
          throw new Error(
            `[pdfjs-serverless] ${filename} is evaluated after PDF.js, ` +
              `so its globals land too late.`,
          )
        }
      }
    },
  }
}

export function pdfjsTypes(): Plugin {
  return {
    name: 'pdfjs-serverless:types',
    async writeBundle(_options, bundle) {
      await cp('node_modules/pdfjs-dist/types', 'dist/types', { recursive: true })
      await explicitImportExtensions('dist/types')

      const typeNames = [
        ...(await readFile('dist/types/src/pdf.d.ts', 'utf8')).matchAll(/^export type (\w+) =/gm),
      ].map(([, name]) => name)
      const pdfjsExports = findEntryChunk(bundle).exports.filter((name) => name !== 'resolvePDFJS')
      const viewerExportUnion = viewerExports.map((name) => `'${name}'`).join(' | ')

      // The explicit `.js` extensions keep the declarations resolvable under
      // `moduleResolution: "nodenext"`.
      const typeExports = `
import * as PDFJS from './types/src/pdf.js'

/**
 * @deprecated Import from \`pdfjs-serverless\` instead. Will be removed in the next major version.
 * @example
 * import { getDocument } from 'pdfjs-serverless'
 *
 * const buffer = await fetch('https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf')
 *   .then(res => res.arrayBuffer())
 *
 * const document = await getDocument({
 *   data: new Uint8Array(buffer),
 *   useSystemFonts: true,
 * }).promise
 *
 * console.log(await document.getMetadata())
 */
declare function resolvePDFJS(): Promise<Omit<typeof PDFJS, ${viewerExportUnion}>>

export { resolvePDFJS }
export type { ${typeNames.join(', ')} } from './types/src/pdf.js'
export { ${pdfjsExports.join(', ')} } from './types/src/pdf.js'
export type { TextContent, TextItem, TextMarkedContent, TextStyle } from './types/src/display/api.js'
`.trimStart()

      await writeFile('dist/index.d.mts', typeExports, 'utf8')
      await writeFile('dist/image-decoders.d.mts', 'export {}\n', 'utf8')
    },
  }
}

/**
 * Collects a chunk and every chunk it reaches through static imports, in
 * evaluation order. External imports have no chunk in the bundle and are
 * skipped.
 */
function collectStaticChunks(entryChunk: OutputChunk, bundle: OutputBundle): OutputChunk[] {
  const visitedChunks = new Set<OutputChunk>()
  const orderedChunks: OutputChunk[] = []

  const visit = (chunk: OutputChunk) => {
    visitedChunks.add(chunk)
    for (const fileName of chunk.imports) {
      const importedChunk = bundle[fileName]
      if (importedChunk?.type === 'chunk' && !visitedChunks.has(importedChunk)) visit(importedChunk)
    }
    orderedChunks.push(chunk)
  }

  visit(entryChunk)
  return orderedChunks
}

/** The `pdfjsLib` global mirrors the export list, so it would keep the viewer alive too. */
function withoutViewerNames(code: string): string {
  const exportPattern = /^export \{([^}]+)\};$/m
  const globalPattern = /^globalThis\.pdfjsLib = \{([^}]+)\};$/m
  const exportList = exportPattern.exec(code)?.[1]
  if (!exportList) {
    throw new Error(
      `[pdfjs-serverless] \`pdfjs-dist/build/pdf.mjs\` has no export list to drop the viewer from, ` +
        `so the PDF.js source has likely drifted.`,
    )
  }
  if (!globalPattern.test(code)) {
    throw new Error(
      `[pdfjs-serverless] \`pdfjs-dist/build/pdf.mjs\` has no \`pdfjsLib\` global to drop the viewer from, ` +
        `so the PDF.js source has likely drifted.`,
    )
  }

  const exportNames = exportList.split(',').map((name) => name.trim())
  const missingNames = viewerExports.filter((name) => !exportNames.includes(name))
  if (missingNames.length > 0) {
    throw new Error(
      `[pdfjs-serverless] PDF.js no longer exports ${missingNames.join(', ')}, ` +
        `so \`viewerExports\` has likely drifted.`,
    )
  }

  const isViewerName = (name: string) => (viewerExports as readonly string[]).includes(name)
  return code
    .replace(
      exportPattern,
      () => `export { ${exportNames.filter((name) => !isViewerName(name)).join(', ')} };`,
    )
    .replace(globalPattern, (_, members: string) => {
      const keptMembers = members
        .split(',')
        .map((member) => member.trim())
        .filter((member) => !isViewerName(member.split(':')[0]!.trim()))
      return `globalThis.pdfjsLib = { ${keptMembers.join(', ')} };`
    })
}

function findEntryChunk(bundle: OutputBundle): OutputChunk {
  const entryChunk = Object.values(bundle).find(
    (output): output is OutputChunk =>
      output.type === 'chunk' && output.isEntry && output.name === 'index',
  )
  if (!entryChunk) throw new Error(`[pdfjs-serverless] The bundle has no \`index\` entry chunk.`)

  return entryChunk
}

/**
 * Appends the missing `.js` extensions to the relative imports of the
 * declarations copied from `pdfjs-dist`. They are generated from JSDoc and
 * partly reference sibling modules without extensions, which resolve to error
 * types under `moduleResolution: "nodenext"`.
 */
async function explicitImportExtensions(directory: string) {
  const filenames = await readdir(directory, { recursive: true })

  for (const filename of filenames) {
    if (!filename.endsWith('.d.ts')) continue

    const filePath = `${directory}/${filename}`
    const content = await readFile(filePath, 'utf8')
    const patchedContent = content.replace(
      /(from\s+|import\()(["'])(\.[^"']+?)(?:\.js)?\2/g,
      (_, importPrefix, quote, specifier) => `${importPrefix}${quote}${specifier}.js${quote}`,
    )

    if (patchedContent !== content) await writeFile(filePath, patchedContent, 'utf8')
  }
}
