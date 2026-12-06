import { chartPng, chartTsv, lookOf, type ChartData, type ChartLook } from './sheetChartData';

/**
 * Copying a spreadsheet chart (Copy in the Chart Design bar, or Ctrl+C on a
 * selected chart), as Excel copies a chart for Word:
 *  - `application/x-gals-chart`: the link (which spreadsheet and chart) plus
 *    the chart as it is now. A GALS document pastes this as a linked chart
 *    that redraws when the table changes;
 *  - `text/html`: the chart as a PNG picture (Word, Google Docs, email), with
 *    the same link in an attribute and a comment as a fallback marker;
 *  - `text/plain`: the chart's data as tab-separated text.
 */

export const CHART_MIME = 'application/x-gals-chart';

export interface ChartClip {
  v: 1;
  kind: 'gals-sheet-chart';
  groupId: string;
  sheetDocId: string;
  chartId: string;
  sheetTitle: string;
  look: ChartLook;
  data: ChartData;
  w: number;
  h: number;
  at: number;
}

export function makeClip(
  p: Omit<ChartClip, 'v' | 'kind' | 'at' | 'look'> & { look: ChartLook },
): ChartClip {
  return { v: 1, kind: 'gals-sheet-chart', at: Date.now(), ...p, look: lookOf(p.look) };
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (ch) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[ch]};`);
const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)));
const unb64 = (s: string) => decodeURIComponent(escape(atob(s)));

/** A chart drawn as a picture URL: PNG when given, else the SVG itself. */
export function svgDataUrl(svg: SVGSVGElement): string {
  return `data:image/svg+xml;base64,${b64(new XMLSerializer().serializeToString(svg))}`;
}

export async function pngDataUrl(svg: SVGSVGElement): Promise<string | null> {
  const blob = await chartPng(svg).catch(() => null);
  if (!blob) return null;
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === 'string' ? r.result : null);
    r.onerror = () => resolve(null);
    r.readAsDataURL(blob);
  });
}

function htmlOf(clip: ChartClip, img: string): string {
  const json = JSON.stringify(clip);
  const title = clip.look.title || 'Chart';
  return `<!--gals-chart:${b64(json)}--><img src="${img}" width="${clip.w}" height="${clip.h}" alt="${esc(title)}" data-gals-chart="${esc(b64(json))}">`;
}

/** Fill a native copy event (Ctrl+C on a selected chart). Synchronous, so the picture must be ready. */
export function fillCopyEvent(
  e: ClipboardEvent | { clipboardData: DataTransfer | null; preventDefault: () => void },
  clip: ChartClip,
  img: string,
) {
  if (!e.clipboardData) return false;
  e.clipboardData.setData(CHART_MIME, JSON.stringify(clip));
  e.clipboardData.setData('text/html', htmlOf(clip, img));
  e.clipboardData.setData('text/plain', chartTsv(clip.data, clip.look.title));
  e.preventDefault();
  return true;
}

/**
 * Copy from a button: a copy event is started (the only way to put a custom
 * type on the clipboard) and filled in; if the browser refuses, the
 * Clipboard API writes the picture and the text.
 */
export async function copyChart(clip: ChartClip, img: string): Promise<boolean> {
  let done = false;
  const onCopy = (e: ClipboardEvent) => {
    done = fillCopyEvent(e, clip, img);
  };
  document.addEventListener('copy', onCopy, true);
  try {
    document.execCommand('copy');
  } catch {
    // fall through to the Clipboard API
  } finally {
    document.removeEventListener('copy', onCopy, true);
  }
  if (done) return true;
  try {
    const items: Record<string, Blob> = {
      'text/html': new Blob([htmlOf(clip, img)], { type: 'text/html' }),
      'text/plain': new Blob([chartTsv(clip.data, clip.look.title)], { type: 'text/plain' }),
    };
    if (img.startsWith('data:image/png')) items['image/png'] = await (await fetch(img)).blob();
    await navigator.clipboard.write([new ClipboardItem(items)]);
    return true;
  } catch {
    return false;
  }
}

function valid(x: unknown): x is ChartClip {
  const c = x as ChartClip;
  return (
    !!c &&
    c.kind === 'gals-sheet-chart' &&
    typeof c.sheetDocId === 'string' &&
    typeof c.chartId === 'string' &&
    !!c.look &&
    !!c.data &&
    Array.isArray(c.data.series)
  );
}

/** A copied chart on a paste's clipboard, or null. */
export function readClip(data: DataTransfer | null): ChartClip | null {
  if (!data) return null;
  try {
    const raw = data.getData(CHART_MIME);
    if (raw) {
      const c = JSON.parse(raw) as unknown;
      if (valid(c)) return c;
    }
  } catch {
    // try the HTML marker
  }
  const html = data.getData('text/html') ?? '';
  const m =
    /<!--gals-chart:([A-Za-z0-9+/=]+)-->/.exec(html) ??
    /data-gals-chart="([A-Za-z0-9+/=]+)"/.exec(html);
  if (!m) return null;
  try {
    const c = JSON.parse(unb64(m[1]!)) as unknown;
    return valid(c) ? c : null;
  } catch {
    return null;
  }
}
