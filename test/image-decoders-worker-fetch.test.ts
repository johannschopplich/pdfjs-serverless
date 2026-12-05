import { describe, expect, it, vi } from 'vitest'
// eslint-disable-next-line antfu/no-import-dist
import { getDocument } from '../dist/index.mjs'
import imageDecodersPdf from './fixtures/image-decoders.pdf?bytes'

// Kept apart from the other image tests, as PDF.js keeps a decoder it loaded
// once. workerd turns `useWasm` off, so the worker never fetches WASM there.
describe.skipIf(globalThis.navigator?.userAgent === 'Cloudflare-Workers')(
  'pdfjs-serverless',
  () => {
    it('hands jbig2.wasm to the registered loader and decodes the images with useWorkerFetch', async () => {
      // @ts-expect-error: Dynamic import from package build.
      const { loadDecoder } = await import('#pdfjs-decoders')
      const loadImageDecoder = vi.fn(loadDecoder)
      vi.stubGlobal(Symbol.for('pdfjs-serverless.loadImageDecoder'), loadImageDecoder)

      const doc = await getDocument({ data: imageDecodersPdf, useWorkerFetch: true }).promise
      const page = await doc.getPage(1)
      await page.getOperatorList()
      const images = await Promise.all(
        ['img_p0_1', 'img_p0_2'].map(
          (name) => new Promise<any>((resolve) => page.objs.get(name, resolve)),
        ),
      )
      await doc.loadingTask.destroy()

      expect(loadImageDecoder).toHaveBeenCalledWith('jbig2.wasm')
      expect(images.map((image) => image?.width)).toEqual([16, 2])
    })
  },
)
