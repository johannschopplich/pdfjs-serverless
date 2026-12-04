// Type-checks the shipped declarations as a `nodenext` consumer would – needs `build` first.
import type { PDFDocumentProxy, resolvePDFJS, TextItem } from 'pdfjs-serverless'
import { getDocument } from 'pdfjs-serverless'
import 'pdfjs-serverless/image-decoders'

export async function consumeBuiltDeclarations(data: Uint8Array): Promise<string[]> {
  const pdf: PDFDocumentProxy = await getDocument({ data }).promise
  const { items } = await (await pdf.getPage(1)).getTextContent()

  return items.filter((item): item is TextItem => 'str' in item).map((item) => item.str)
}

// @ts-expect-error: The serverless build leaves out the viewer layers.
export type { TextLayer } from 'pdfjs-serverless'

export type ResolvedPDFJS = Awaited<ReturnType<typeof resolvePDFJS>>
export type ResolvedGetDocument = ResolvedPDFJS['getDocument']
// @ts-expect-error: `resolvePDFJS()` leaves out the viewer layers too.
export type ResolvedTextLayer = ResolvedPDFJS['TextLayer']
