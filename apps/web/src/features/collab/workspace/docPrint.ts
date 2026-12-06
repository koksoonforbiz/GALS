import type { Editor } from '@tiptap/react';
import { pngDataUrl } from './chartClipboard';

/**
 * Print (or save as PDF from the print dialog) and download a shared document
 * as a Word-readable file. Both start from the editor's rendered pages, so
 * images already shown are included; the on-screen page decorations,
 * teammates' carets, paste chips and comment highlights are left out. Real A4
 * pages with 2 cm margins in print; manual page breaks start a new page.
 */

const PRINT_CSS = `
@page { size: A4; margin: 20mm; }
body { font-family: Arial, Helvetica, sans-serif; font-size: 11pt; line-height: 1.5; color: #111; margin: 0; }
h1 { font-size: 20pt; } h2 { font-size: 16pt; } h3 { font-size: 13pt; }
img { max-width: 100%; }
table { border-collapse: collapse; width: 100%; margin: 8px 0; }
td, th { border: 1px solid #999; padding: 4px 6px; vertical-align: top; }
th { background: #f3f4f6; }
blockquote { border-left: 3px solid #ccc; margin-left: 0; padding-left: 12px; color: #444; }
pre { background: #f4f4f4; padding: 8px; white-space: pre-wrap; }
ul[data-type="taskList"] { list-style: none; padding-left: 0; }
ul[data-type="taskList"] li { display: flex; gap: 6px; }
.collab-page-break { break-after: page; page-break-after: always; height: 0; border: 0; }
.collab-page-break::after { content: none; }
figure.collab-doc-chart { margin: 8px auto; text-align: center; break-inside: avoid; }
figure.collab-doc-chart > div > div { border: 0 !important; }
`;

function cleanCopy(editor: Editor): HTMLElement {
  const copy = editor.view.dom.cloneNode(true) as HTMLElement;
  copy
    .querySelectorAll(
      '.collab-page-gap, [class*="collaboration-carets"], [data-testid="collab-paste-chip"], .ProseMirror-widget, .ProseMirror-gapcursor, [data-chart-tools], [data-testid="collab-sheet-chart-tip"]',
    )
    .forEach((n) => n.remove());
  copy.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
  copy.querySelectorAll('input[type="checkbox"]').forEach((n) => {
    const box = n as HTMLInputElement;
    if (box.checked) box.setAttribute('checked', '');
  });
  // Comment and find highlights are on-screen only.
  copy
    .querySelectorAll('.collab-comment-anchor, .collab-find-match, .collab-find-current')
    .forEach((n) => {
      n.replaceWith(...Array.from(n.childNodes));
    });
  return copy;
}

const cleanBody = (editor: Editor) => cleanCopy(editor).innerHTML;

/** Charts become pictures (Word does not draw inline SVG). */
async function chartsAsPictures(copy: HTMLElement): Promise<string> {
  const svgs = Array.from(copy.querySelectorAll<SVGSVGElement>('figure.collab-doc-chart svg'));
  for (const svg of svgs) {
    const url = await pngDataUrl(svg).catch(() => null);
    if (!url) continue;
    const img = document.createElement('img');
    img.src = url;
    img.width = svg.width.baseVal.value;
    img.height = svg.height.baseVal.value;
    img.alt = svg.getAttribute('aria-label') ?? 'Chart';
    svg.replaceWith(img);
  }
  return copy.innerHTML;
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (ch) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[ch]};`);

function htmlDocument(title: string, body: string, word = false): string {
  return `<!doctype html><html${word ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"' : ''} lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${PRINT_CSS}</style></head><body>${body}</body></html>`;
}

/** The browser's print dialog, which also offers "Save as PDF". */
export function printDoc(editor: Editor, title: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(htmlDocument(title, cleanBody(editor)));
  doc.close();
  const images = Array.from(doc.images);
  const ready = Promise.all(
    images.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise((r) => img.addEventListener('load', r, { once: true })),
    ),
  );
  void Promise.race([ready, new Promise((r) => setTimeout(r, 3000))]).then(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  });
}

/** A .doc file (HTML that Word, LibreOffice and Google Docs open). */
export async function downloadDoc(editor: Editor, title: string) {
  const body = await chartsAsPictures(cleanCopy(editor));
  const blob = new Blob(['\uFEFF', htmlDocument(title, body, true)], {
    type: 'application/msword',
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'document'}.doc`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
