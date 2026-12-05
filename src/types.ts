import type * as PDFJS from './types'

// The declarations of `pdfjs-serverless`.

/**
 * @deprecated Import from `pdfjs-serverless` instead. Will be removed in the next major version.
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
export declare function resolvePDFJS(): Promise<Omit<typeof PDFJS, 'resolvePDFJS'>>

export type {
  DocumentInitParameters,
  PDFOperatorList,
  TextContent,
  TextItem,
  TextMarkedContent,
  TextStyle,
} from 'pdfjs-dist/types/src/display/api'
export type { Metadata } from 'pdfjs-dist/types/src/display/metadata'
export type { OptionalContentConfig } from 'pdfjs-dist/types/src/display/optional_content_config'
export type {
  OnProgressParameters,
  PageViewport,
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist/types/src/pdf'
export {
  AbortException,
  AnnotationEditorParamsType,
  AnnotationEditorType,
  AnnotationMode,
  AnnotationType,
  applyOpacity,
  build,
  createValidAbsoluteUrl,
  CSSConstants,
  FeatureTest,
  fetchData,
  findContrastColor,
  getDocument,
  getFilenameFromUrl,
  getPdfFilenameFromUrl,
  getRGB,
  getRGBA,
  getUuid,
  GlobalWorkerOptions,
  ImageKind,
  InvalidPDFException,
  isDataScheme,
  isPdfFile,
  isValidExplicitDest,
  makeArr,
  makeMap,
  makeObj,
  makeSet,
  MathClamp,
  noContextMenu,
  normalizeUnicode,
  OPS,
  OutputScale,
  PasswordException,
  PasswordResponses,
  PDFDataRangeTransport,
  PDFDateString,
  PDFWorker,
  PermissionFlag,
  PixelsPerInch,
  RenderingCancelledException,
  ResponseException,
  shadow,
  stopEvent,
  SupportedImageMimeTypes,
  updateUrlHash,
  Util,
  VerbosityLevel,
  version,
} from 'pdfjs-dist/types/src/pdf'
