import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SheetChart } from './SheetChart';
import { downloadChartPng } from './sheetChartData';
import { watchChart, type LinkState } from './linkedSheets';
import {
  SIZES,
  sameChart,
  snapshots,
  writeSnapshot,
  type ChartContext,
  type ChartNodeAttrs,
  type ChartSnap,
} from './linkedChart';

/**
 * The chart inside a document (see linkedChart.ts). Linked charts follow the
 * spreadsheet live; the saved copy beside the text is brought up to date by
 * members who can edit the document: at once with "Update now", before the
 * document is submitted, and otherwise at most every 5 minutes, so the
 * document's history does not fill with chart copies.
 */

export const AUTO_SAVE_MS = 5 * 60_000;

interface Props {
  attrs: ChartNodeAttrs;
  selected: boolean;
  ctx: ChartContext | null;
  setAttrs: (patch: Partial<ChartNodeAttrs>) => void;
  select: () => void;
}

function useSnapshot(ctx: ChartContext | null, linkId: string): ChartSnap | undefined {
  const [snap, setSnap] = useState<ChartSnap | undefined>(() =>
    ctx?.ydoc ? snapshots(ctx.ydoc).get(linkId) : undefined,
  );
  useEffect(() => {
    const ydoc = ctx?.ydoc;
    if (!ydoc) return;
    const map = snapshots(ydoc);
    const read = () => setSnap(map.get(linkId));
    read();
    map.observe(read);
    return () => map.unobserve(read);
  }, [ctx?.ydoc, linkId]);
  return snap;
}

function LinkedChart({ attrs, selected, ctx, setAttrs }: Props) {
  const snap = useSnapshot(ctx, attrs.linkId);
  const [live, setLive] = useState<LinkState>({ status: 'loading' });
  const [note, setNote] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement | null>(null);
  const [avail, setAvail] = useState(attrs.width);

  useEffect(() => {
    if (!attrs.linked || !attrs.sheetDocId || !attrs.chartId) return;
    if (ctx && attrs.groupId && attrs.groupId !== ctx.groupId) {
      setLive({ status: 'unavailable' });
      return;
    }
    return watchChart(attrs.sheetDocId, attrs.chartId, setLive);
  }, [attrs.linked, attrs.sheetDocId, attrs.chartId, attrs.groupId, ctx]);

  useEffect(() => {
    const el = box.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth));
    ro.observe(el);
    setAvail(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const showLive = attrs.linked && live.status === 'live';
  const look = showLive ? live.look : snap?.look;
  const data = showLive ? live.data : snap?.data;
  const sheetTitle = snap?.sheetTitle || 'the spreadsheet';

  const save = (by: 'auto' | 'button') => {
    const ydoc = ctx?.ydoc;
    if (!ydoc || live.status !== 'live' || !ctx?.canEdit()) return false;
    if (sameChart(snap, live.look, live.data)) return true;
    writeSnapshot(ydoc, attrs.linkId, {
      look: live.look,
      data: live.data,
      sheetTitle: snap?.sheetTitle ?? '',
      at: Date.now(),
      by: ctx.me.id,
    });
    if (by === 'button') ctx.changed?.('refreshed', attrs);
    return true;
  };

  // The saved copy follows the live chart, at most every AUTO_SAVE_MS.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!attrs.linked || live.status !== 'live' || !ctx?.canEdit()) return;
    if (sameChart(snap, live.look, live.data)) return;
    const wait = snap ? Math.max(0, snap.at + AUTO_SAVE_MS - Date.now()) : 0;
    const t = window.setTimeout(() => saveRef.current('auto'), wait);
    return () => window.clearTimeout(t);
  }, [attrs.linked, live, snap, ctx]);

  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 4000);
    return () => window.clearTimeout(t);
  }, [note]);

  const canEdit = !!ctx?.canEdit();
  const width = Math.max(160, Math.min(attrs.width, avail || attrs.width));
  const height = Math.round(width * attrs.ratio);

  let caption: string;
  if (!attrs.linked) caption = 'Not linked: this chart no longer changes with the spreadsheet.';
  else if (live.status === 'live')
    caption = `Linked to ${sheetTitle}: it updates when the table changes.`;
  else if (live.status === 'loading') caption = `Linked to ${sheetTitle}. Connecting...`;
  else if (live.status === 'missing')
    caption = `This chart was deleted from ${sheetTitle}. Showing the last saved version.`;
  else caption = `Linked to ${sheetTitle}. Showing the last saved version.`;

  const btn =
    'rounded border border-gray-300 bg-white px-2 py-0.5 text-xs hover:bg-gray-50 disabled:opacity-50';
  return (
    <div ref={box} style={{ width }} className="mx-auto my-2">
      {selected && (
        <div
          data-chart-tools
          data-testid="collab-doc-chart-tools"
          className="mb-1 flex flex-wrap items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1"
          role="toolbar"
          aria-label="Chart"
        >
          {attrs.linked && canEdit && (
            <button
              type="button"
              className={btn}
              data-testid="collab-doc-chart-refresh"
              disabled={live.status !== 'live'}
              onClick={() => {
                if (save('button')) setNote('Chart updated from the spreadsheet.');
              }}
            >
              Update now
            </button>
          )}
          {attrs.linked && ctx?.openSheet && (
            <button
              type="button"
              className={btn}
              data-testid="collab-doc-chart-open"
              onClick={() => ctx.openSheet?.(attrs.sheetDocId, attrs.chartId)}
            >
              Open spreadsheet
            </button>
          )}
          {canEdit &&
            (Object.keys(SIZES) as Array<keyof typeof SIZES>).map((k) => (
              <button
                key={k}
                type="button"
                className={`${btn} ${attrs.width === SIZES[k] ? 'border-blue-600 text-blue-800' : ''}`}
                aria-pressed={attrs.width === SIZES[k]}
                aria-label={`Size ${{ S: 'small', M: 'medium', L: 'large' }[k]}`}
                data-testid={`collab-doc-chart-size-${k}`}
                onClick={() => {
                  setAttrs({ width: SIZES[k] });
                  ctx?.changed?.('resized', { ...attrs, width: SIZES[k] });
                }}
              >
                {k}
              </button>
            ))}
          <button
            type="button"
            className={btn}
            disabled={!look}
            onClick={() =>
              svg.current && void downloadChartPng(svg.current, look?.title || 'chart')
            }
          >
            Download picture
          </button>
          {attrs.linked && canEdit && (
            <button
              type="button"
              className={`${btn} ml-auto`}
              data-testid="collab-doc-chart-unlink"
              title="Keep the chart as it is now; it will no longer change with the spreadsheet."
              onClick={() => {
                save('auto');
                setAttrs({ linked: false });
                ctx?.changed?.('unlinked', attrs);
              }}
            >
              Unlink
            </button>
          )}
        </div>
      )}
      <div
        className="overflow-hidden rounded border border-gray-200 bg-white"
        data-testid="collab-doc-chart-body"
        data-source={showLive ? 'live' : snap ? 'saved' : 'none'}
        data-live-status={attrs.linked ? live.status : 'unlinked'}
        data-values={data?.series.map((x) => x.values.join(',')).join('|') ?? ''}
        style={{ height }}
      >
        {look && data ? (
          <SheetChart
            look={look}
            data={data}
            width={width - 2}
            height={height - 2}
            svgRef={(el) => {
              svg.current = el;
            }}
          />
        ) : (
          <p className="p-4 text-sm text-gray-500">
            {live.status === 'loading' ? 'Loading the chart...' : 'This chart is not available.'}
          </p>
        )}
      </div>
      <figcaption
        className="mt-1 text-center text-xs text-gray-500"
        data-chart-tools
        data-testid="collab-doc-chart-caption"
      >
        {note ?? caption}
      </figcaption>
    </div>
  );
}

export function renderChartView(mount: HTMLElement, props: Props) {
  const root = createRoot(mount);
  root.render(<LinkedChart {...props} />);
  return {
    render: (p: Props) => root.render(<LinkedChart {...p} />),
    unmount: () => root.unmount(),
  };
}
