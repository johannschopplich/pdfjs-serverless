// eslint-disable-next-line antfu/no-import-dist
import type { PDFPageProxy } from '../dist/index.mjs'

/** The images of `image-decoders.pdf` after `getOperatorList`; a failed decode resolves to `null`. */
export function getImages(page: PDFPageProxy): Promise<any[]> {
  return Promise.all(
    ['img_p0_1', 'img_p0_2'].map(
      (name) => new Promise<any>((resolve) => page.objs.get(name, resolve)),
    ),
  )
}
