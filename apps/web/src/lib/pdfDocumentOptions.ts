/**
 * pdf.js <Document options>: character maps (CJK and other non-Latin fonts)
 * and standard font data (PDFs that do not embed Helvetica, Times, ...).
 * Served from our own origin by the gals:pdfjs-assets Vite plugin, because
 * the production Content-Security-Policy only allows same-origin fetches.
 * Module-level constant so react-pdf sees a stable object across renders.
 */
export const PDF_DOCUMENT_OPTIONS = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
} as const;
