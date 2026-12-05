// `pdfjs-serverless/image-decoders` registers the decoders under this symbol,
// so a bundle that only extracts text leaves them out. Without them, PDF.js
// skips the images that need a decoder, with warnings.
export function loadImageDecoder(fileName) {
  const loader = globalThis[Symbol.for('pdfjs-serverless.loadImageDecoder')]
  if (!loader) {
    throw new Error(
      `Import "pdfjs-serverless/image-decoders" to decode CCITT, JBIG2, and JPEG 2000 images (${fileName})`,
    )
  }
  return loader(fileName)
}
