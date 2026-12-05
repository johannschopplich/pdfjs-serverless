import type { RolldownOptions } from 'rolldown'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig } from 'rolldown'
import {
  decodersModuleSpecifier,
  dropViewer,
  patchPDFJSSource,
  routeToPonyfills,
} from './src/rolldown/plugins'
import { preprocessPDFJS } from './src/rolldown/preprocess'

// Real path, since Rolldown identifies modules by it.
const pdfjsDir = realpathSync('vendor/pdf.js')
const pdfjsSourceDir = join(pdfjsDir, 'src')
const serverlessDir = resolve('src')
const { version, commit } = readPDFJSBuild()

const config: RolldownOptions = defineConfig({
  input: {
    index: 'src/index.mjs',
    'image-decoders': 'src/image-decoders.mjs',
    'pdfjs-decoders': 'src/decoders/default.mjs',
    'pdfjs-decoders-workerd': 'src/decoders/workerd.mjs',
  },
  external: [decodersModuleSpecifier],
  resolve: {
    alias: {
      'pdfjs-external': join(pdfjsDir, 'external'),
      // The aliases of the `generic` target in PDF.js' `gulpfile.mjs`.
      pdfjs: pdfjsSourceDir,
      'display-binary_data_factory': join(serverlessDir, 'binary-data-factory.mjs'),
      'display-network_stream': join(pdfjsSourceDir, 'display/network_stream.js'),
      'display-node_utils': join(serverlessDir, 'node-utils.mjs'),
    },
  },
  // An unresolved import would become an external one.
  onLog(level, log, defaultHandler) {
    if (log.code === 'UNRESOLVED_IMPORT') defaultHandler('error', log)
    else defaultHandler(level, log)
  },
  // The root `"sideEffects"` field marks the sources read here side-effect-free
  // too, which would drop the modules whose only job is to mutate globals. Only
  // an explicit rule outranks the manifest – a blanket `moduleSideEffects: true`
  // does not.
  treeshake: {
    moduleSideEffects: [
      { test: /[\\/]src[\\/](mocks|polyfills|image-decoders)\.mjs$/, sideEffects: true },
      // The editor modules only declare, but Rolldown counts their classes'
      // static fields as side effects, which would keep the editors after
      // `dropViewer` removed their exports.
      { test: /[\\/]src[\\/]display[\\/]editor[\\/]/, sideEffects: false },
    ],
  },
  moduleTypes: {
    '.wasm': 'binary',
  },
  output: {
    dir: 'dist',
    entryFileNames: '[name].mjs',
    chunkFileNames: 'pdfjs-[name].mjs',
    format: 'esm',
    sourcemap: false,
    // PDF.js reads function and class names at runtime.
    minify: {
      compress: {
        target: 'es2022',
        keepNames: { function: true, class: true },
      },
      mangle: {
        keepNames: { function: true, class: true },
      },
      codegen: {
        legalComments: 'none',
      },
    },
  },
  plugins: [
    preprocessPDFJS({
      pdfjsDir,
      // The `generic` target of PDF.js' `gulpfile.mjs`.
      defines: {
        SKIP_BABEL: true,
        WORKER_THREAD: false,
        TESTING: false,
        COVERAGE: false,
        INTERNAL_EVT: randomUUID(),
        GENERIC: true,
        MOZCENTRAL: false,
        GECKOVIEW: false,
        CHROME: false,
        MINIFIED: false,
        COMPONENTS: false,
        LIB: false,
        IMAGE_DECODERS: false,
        INTERNAL_VIEWER: false,
        BUNDLE_VERSION: version,
        BUNDLE_BUILD: commit,
      },
      rawImportModule: join(serverlessDir, 'raw-import.mjs'),
    }),
    patchPDFJSSource(pdfjsDir),
    dropViewer(pdfjsSourceDir),
    routeToPonyfills(),
  ],
})

export default config

// PDF.js derives its version from the commit count since `pdfjs.config`'s
// base commit, which the shallow checkout lacks.
function readPDFJSBuild() {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', pdfjsDir, ...args], { encoding: 'utf8' }).trim()
  return {
    version: git('describe', '--tags', '--exact-match').replace(/^v/, ''),
    commit: git('rev-parse', '--short=9', 'HEAD'),
  }
}
