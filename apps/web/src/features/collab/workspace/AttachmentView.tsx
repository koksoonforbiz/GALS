import { useEffect, useRef, useState } from 'react';
import { Document, Page } from 'react-pdf';
import { attachmentUrl, fileKind, formatBytes, type Attachment } from './chatModel';

/**
 * One chat attachment (Prompt 6): images inline (click for a larger view),
 * PDFs as their first page, Office and text files as an icon with name and
 * size. Actions: download, pin to the group's resources, insert an image
 * into the open document, and (staff door only) remove on request.
 */
export default function AttachmentView({
  attachment: a,
  onDownload,
  onPin,
  onInsert,
  onRemove,
}: {
  attachment: Attachment;
  onDownload: (a: Attachment) => void;
  onPin?: (a: Attachment) => void;
  onInsert?: (a: Attachment) => void;
  onRemove?: (a: Attachment) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const [pdfFailed, setPdfFailed] = useState(false);
  const [seen, setSeen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const isPdf = a.mime === 'application/pdf';

  // Fetch the short-lived link only when the attachment scrolls into view.
  useEffect(() => {
    const el = box.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') return setSeen(true);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);

  useEffect(() => {
    if (!seen || a.removed || (!a.isImage && !isPdf)) return;
    let live = true;
    attachmentUrl(a.id)
      .then((u) => live && setUrl(u))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [seen, a.id, a.removed, a.isImage, isPdf]);

  if (a.removed) {
    return <p className="text-[11px] italic text-gray-500">This file was removed.</p>;
  }

  const download = async () => {
    onDownload(a);
    const link = document.createElement('a');
    link.href = await attachmentUrl(a.id);
    link.download = a.originalName;
    link.rel = 'noopener';
    link.click();
  };

  return (
    <div
      ref={box}
      className="mt-1 rounded border border-gray-200 bg-white p-1.5"
      data-testid="collab-attachment"
    >
      {a.isImage && url && (
        <button
          type="button"
          onClick={() => setBig(true)}
          className="block"
          aria-label={`View ${a.originalName}`}
        >
          <img src={url} alt={a.originalName} className="max-h-40 max-w-full rounded" />
        </button>
      )}
      {isPdf && url && !pdfFailed && (
        <div className="max-h-48 overflow-hidden" data-testid="collab-pdf-preview">
          <Document file={url} onLoadError={() => setPdfFailed(true)} loading={null} error={null}>
            <Page
              pageNumber={1}
              width={220}
              renderTextLayer={false}
              renderAnnotationLayer={false}
            />
          </Document>
        </div>
      )}
      <div className="flex items-center gap-1.5 text-[11px]">
        {!a.isImage && (
          <span className="rounded bg-gray-100 px-1 py-0.5 text-[10px] font-semibold text-gray-700">
            {fileKind(a)}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-gray-800" title={a.originalName}>
          {a.originalName}
        </span>
        <span className="shrink-0 text-gray-500">{formatBytes(a.sizeBytes)}</span>
      </div>
      <div className="mt-0.5 flex flex-wrap gap-2 text-[11px]">
        <button
          type="button"
          className="text-blue-700 hover:underline"
          onClick={() => void download()}
        >
          Download
        </button>
        {onPin && (
          <button type="button" className="text-blue-700 hover:underline" onClick={() => onPin(a)}>
            {a.pinned ? 'Unpin' : 'Pin to resources'}
          </button>
        )}
        {onInsert && a.isImage && (
          <button
            type="button"
            className="text-blue-700 hover:underline"
            onClick={() => onInsert(a)}
          >
            Insert into document
          </button>
        )}
        {onRemove && (
          <button
            type="button"
            className="text-red-700 hover:underline"
            onClick={() => onRemove(a)}
          >
            Remove file
          </button>
        )}
      </div>
      {big && url && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
          role="dialog"
          aria-label={a.originalName}
          onClick={() => setBig(false)}
        >
          <img src={url} alt={a.originalName} className="max-h-full max-w-full rounded bg-white" />
          <button
            type="button"
            className="absolute right-4 top-4 rounded bg-white px-2 py-1 text-sm"
            onClick={() => setBig(false)}
          >
            Close
          </button>
        </div>
      )}
    </div>
  );
}
