import { useEffect, useState } from 'react';
import { api, ApiError } from '../../../lib/api';

/**
 * Resource viewer inside the workspace (Prompt 5): PDFs and images open in
 * place; CSV and XLSX datasets show a preview table; everything can be
 * downloaded. Opening and downloading are logged by the caller.
 */
export interface WorkspaceResource {
  id: string;
  kind: 'file' | 'dataset' | 'link';
  title: string;
  mime: string | null;
  sizeBytes: number | null;
  url: string | null;
}

interface Preview {
  columns: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
  sheet?: string;
}

export default function ResourceViewer({
  resource,
  onClose,
  onDownload,
  downloadPath,
  onOpenAsSheet,
}: {
  resource: WorkspaceResource;
  onClose: () => void;
  onDownload: () => void;
  /** Where the short-lived link comes from (chat attachments pinned to resources use their own route). */
  downloadPath?: string;
  /** Datasets: copy into a new group spreadsheet. */
  onOpenAsSheet?: () => Promise<void>;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const isPdf = resource.mime === 'application/pdf';
  const isImage = (resource.mime ?? '').startsWith('image/');

  useEffect(() => {
    let live = true;
    api
      .get<{ url: string }>(downloadPath ?? `/collab/resources/${resource.id}/download`)
      .then((r) => live && setUrl(r.url))
      .catch(() => live && setError('This file could not be opened.'));
    if (resource.kind === 'dataset') {
      api
        .get<Preview>(`/collab/resources/${resource.id}/preview`)
        .then((p) => live && setPreview(p))
        .catch(
          (e) => live && setError(e instanceof ApiError ? e.message : 'No preview for this file.'),
        );
    }
    return () => {
      live = false;
    };
  }, [resource.id, resource.kind, downloadPath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const download = () => {
    if (!url) return;
    onDownload();
    const a = document.createElement('a');
    a.href = url;
    a.download = resource.title;
    a.rel = 'noopener';
    a.click();
  };

  return (
    <div
      className="absolute inset-0 z-20 flex flex-col bg-white"
      role="dialog"
      aria-label={resource.title}
      data-testid="collab-resource-viewer"
    >
      <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
          data-testid="collab-viewer-back"
        >
          &larr; Back to document
        </button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-900">
          {resource.title}
        </span>
        {onOpenAsSheet && (
          <button
            type="button"
            disabled={opening}
            onClick={() => {
              setOpening(true);
              void onOpenAsSheet()
                .catch(() => setError('This dataset could not be opened as a spreadsheet.'))
                .finally(() => setOpening(false));
            }}
            className="rounded border border-blue-300 bg-blue-50 px-2 py-0.5 text-xs text-blue-800 hover:bg-blue-100 disabled:opacity-40"
            data-testid="collab-open-as-sheet"
          >
            {opening ? 'Opening...' : 'Open as a group spreadsheet'}
          </button>
        )}
        <button
          type="button"
          onClick={download}
          disabled={!url}
          className="rounded border border-gray-300 px-2 py-0.5 text-xs hover:bg-gray-50 disabled:opacity-40"
        >
          Download
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {error && <p className="text-sm text-amber-700">{error}</p>}
        {isPdf && url && (
          <iframe title={resource.title} src={url} className="h-full w-full border-0" />
        )}
        {isImage && url && (
          <img src={url} alt={resource.title} className="mx-auto max-h-full max-w-full" />
        )}
        {resource.kind === 'dataset' && preview && (
          <div>
            <p className="mb-2 text-xs text-gray-500">
              {preview.truncated
                ? `Showing the first ${preview.rows.length} of ${preview.totalRows} rows.`
                : `${preview.totalRows} rows.`}
              {preview.sheet ? ` Sheet: ${preview.sheet}.` : ''} Download the file to see
              everything.
            </p>
            <table
              className="min-w-full border-collapse text-xs"
              data-testid="collab-dataset-preview"
            >
              <thead>
                <tr>
                  {preview.columns.map((c, i) => (
                    <th
                      key={i}
                      className="sticky top-0 border border-gray-200 bg-gray-50 px-2 py-1 text-left font-semibold"
                    >
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((v, j) => (
                      <td key={j} className="border border-gray-200 px-2 py-0.5">
                        {v}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isPdf && !isImage && resource.kind !== 'dataset' && !error && (
          <p className="text-sm text-gray-600">
            This file cannot be shown here. Use Download to open it on your computer.
          </p>
        )}
      </div>
    </div>
  );
}
