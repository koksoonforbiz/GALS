import * as Y from 'yjs';

/**
 * Server-side export of a shared document (Prompt 5 submissions): the Yjs
 * state the server stored becomes ProseMirror JSON and a standalone HTML file.
 * Built from the server's own copy, never from what a browser sends, so a
 * submission is exactly what the group wrote. HTML output escapes all text and
 * keeps only http, https and mailto links.
 */

export interface PmMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface PmNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PmNode[];
  text?: string;
  marks?: PmMark[];
}

/**
 * A spreadsheet chart pasted into the document (7 December 2026): the node
 * holds the link, the document's `chartSnapshots` map what the chart showed
 * when it was last brought up to date. The export copies that saved chart
 * into the node (attrs.chart), checked and capped, so a submission keeps the
 * chart as it was submitted.
 */
export interface ExportChart {
  title: string;
  type: string;
  sheetTitle: string;
  categories: string[];
  series: Array<{ name: string; values: Array<number | null> }>;
}

const MAX_CHART_POINTS = 500;
const MAX_CHART_SERIES = 8;
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function exportChart(snap: unknown): ExportChart | null {
  const s = snap as {
    look?: { title?: unknown; type?: unknown };
    data?: { categories?: unknown; xs?: unknown; series?: unknown };
    sheetTitle?: unknown;
  } | null;
  if (!s?.look || !s.data || !Array.isArray(s.data.series)) return null;
  const xs = Array.isArray(s.data.xs) ? s.data.xs : null;
  const cats = Array.isArray(s.data.categories) ? s.data.categories : [];
  const n = Math.min(MAX_CHART_POINTS, Math.max(cats.length, xs?.length ?? 0));
  const categories = Array.from({ length: n }, (_, i) =>
    xs ? String(num(xs[i]) ?? '') : str(cats[i], 120),
  );
  const series = (s.data.series as Array<{ name?: unknown; values?: unknown }>)
    .slice(0, MAX_CHART_SERIES)
    .map((x) => ({
      name: str(x?.name, 120),
      values: Array.from({ length: n }, (_, i) =>
        Array.isArray(x?.values) ? num(x.values[i]) : null,
      ),
    }));
  return {
    title: str(s.look.title),
    type: str(s.look.type, 20),
    sheetTitle: str(s.sheetTitle),
    categories,
    series,
  };
}

/** Y.XmlFragment (the Tiptap Collaboration field) to ProseMirror JSON. */
export function fragmentToJson(fragment: Y.XmlFragment): PmNode {
  const charts = fragment.doc?.getMap('chartSnapshots');
  return { type: 'doc', content: childrenToJson(fragment.toArray(), charts) };
}

function childrenToJson(
  children: Array<Y.XmlElement | Y.XmlText | Y.XmlHook>,
  charts?: Y.Map<unknown>,
): PmNode[] {
  const out: PmNode[] = [];
  for (const child of children) {
    if (child instanceof Y.XmlElement) {
      const attrs = { ...(child.getAttributes() as Record<string, unknown>) };
      if (child.nodeName === 'sheetChart') {
        delete attrs.chart;
        const chart = exportChart(charts?.get(String(attrs.linkId ?? '')));
        if (chart) attrs.chart = chart;
      }
      const node: PmNode = { type: child.nodeName };
      if (Object.keys(attrs).length) node.attrs = attrs;
      const content = childrenToJson(child.toArray(), charts);
      if (content.length) node.content = content;
      out.push(node);
    } else if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as Array<{
        insert: unknown;
        attributes?: Record<string, unknown>;
      }>) {
        if (typeof op.insert !== 'string' || op.insert.length === 0) continue;
        const node: PmNode = { type: 'text', text: op.insert };
        if (op.attributes) {
          node.marks = Object.entries(op.attributes)
            .filter(([name]) => name !== 'ychange')
            .map(([name, value]) =>
              value && typeof value === 'object' && Object.keys(value).length
                ? { type: name, attrs: value as Record<string, unknown> }
                : { type: name },
            );
          if (!node.marks.length) delete node.marks;
        }
        out.push(node);
      }
    }
  }
  return out;
}

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function safeHref(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
}

// Style values from the editor's formatting marks and attributes, allowed only
// in safe shapes (no url(), no expressions, nothing that closes the attribute).
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.\s,%]+\)|[a-z]{3,20})$/i;
const SAFE_FONT = /^[a-z0-9 ,'"-]{1,80}$/i;
const SAFE_SIZE = /^\d{1,2}(\.\d)?(px|pt|em|rem)$/;
const ALIGN = new Set(['left', 'center', 'right', 'justify']);

function textStyleCss(attrs: Record<string, unknown> | undefined): string {
  if (!attrs) return '';
  const css: string[] = [];
  const color = typeof attrs.color === 'string' ? attrs.color.trim() : '';
  const font = typeof attrs.fontFamily === 'string' ? attrs.fontFamily.trim() : '';
  const size = typeof attrs.fontSize === 'string' ? attrs.fontSize.trim() : '';
  if (color && SAFE_COLOR.test(color)) css.push(`color:${color}`);
  if (font && SAFE_FONT.test(font)) css.push(`font-family:${font.replace(/"/g, "'")}`);
  if (size && SAFE_SIZE.test(size)) css.push(`font-size:${size}`);
  return css.join(';');
}

function alignAttr(attrs: Record<string, unknown> | undefined): string {
  const a = attrs?.textAlign;
  return typeof a === 'string' && ALIGN.has(a) && a !== 'left' ? ` style="text-align:${a}"` : '';
}

function cellAttrs(attrs: Record<string, unknown> | undefined): string {
  const span = (k: string) => {
    const n = Number(attrs?.[k]);
    return Number.isInteger(n) && n > 1 && n <= 50 ? ` ${k}="${n}"` : '';
  };
  return span('colspan') + span('rowspan');
}

function markWrap(text: string, marks: PmMark[] = []): string {
  let html = esc(text);
  for (const m of marks) {
    switch (m.type) {
      case 'bold':
        html = `<strong>${html}</strong>`;
        break;
      case 'italic':
        html = `<em>${html}</em>`;
        break;
      case 'strike':
        html = `<s>${html}</s>`;
        break;
      case 'underline':
        html = `<u>${html}</u>`;
        break;
      case 'code':
        html = `<code>${html}</code>`;
        break;
      case 'subscript':
        html = `<sub>${html}</sub>`;
        break;
      case 'superscript':
        html = `<sup>${html}</sup>`;
        break;
      case 'highlight': {
        const c = typeof m.attrs?.color === 'string' ? m.attrs.color.trim() : '';
        html = `<mark${c && SAFE_COLOR.test(c) ? ` style="background-color:${c}"` : ''}>${html}</mark>`;
        break;
      }
      case 'textStyle': {
        const css = textStyleCss(m.attrs);
        if (css) html = `<span style="${esc(css)}">${html}</span>`;
        break;
      }
      case 'link': {
        const href = safeHref(m.attrs?.href);
        if (href) html = `<a href="${esc(href)}" rel="noopener noreferrer">${html}</a>`;
        break;
      }
      default:
        break;
    }
  }
  return html;
}

export function nodeToHtml(node: PmNode): string {
  const inner = () => (node.content ?? []).map(nodeToHtml).join('');
  switch (node.type) {
    case 'doc':
      return inner();
    case 'text':
      return markWrap(node.text ?? '', node.marks);
    case 'paragraph':
      return `<p${alignAttr(node.attrs)}>${inner()}</p>`;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2) || 2));
      return `<h${level}${alignAttr(node.attrs)}>${inner()}</h${level}>`;
    }
    case 'table':
      return `<table>${inner()}</table>`;
    case 'tableRow':
      return `<tr>${inner()}</tr>`;
    case 'tableHeader':
      return `<th${cellAttrs(node.attrs)}>${inner()}</th>`;
    case 'tableCell':
      return `<td${cellAttrs(node.attrs)}>${inner()}</td>`;
    case 'taskList':
      return `<ul class="tasks">${inner()}</ul>`;
    case 'taskItem': {
      const done = node.attrs?.checked === true || node.attrs?.checked === 'true';
      return `<li class="task">${done ? '&#9745;' : '&#9744;'} ${inner()}</li>`;
    }
    case 'pageBreak':
      return '<div class="page-break"></div>';
    case 'bulletList':
      return `<ul>${inner()}</ul>`;
    case 'orderedList': {
      const start = Number(node.attrs?.start ?? 1);
      return `<ol${Number.isInteger(start) && start !== 1 ? ` start="${start}"` : ''}>${inner()}</ol>`;
    }
    case 'listItem':
      return `<li>${inner()}</li>`;
    case 'blockquote':
      return `<blockquote>${inner()}</blockquote>`;
    case 'codeBlock':
      return `<pre><code>${inner()}</code></pre>`;
    case 'horizontalRule':
      return '<hr>';
    case 'hardBreak':
      return '<br>';
    case 'collabImage': {
      // An image shared in the group chat (Prompt 6). The file stays in
      // storage behind the membership check, so the export names it.
      const alt = typeof node.attrs?.alt === 'string' && node.attrs.alt ? node.attrs.alt : 'image';
      return `<p class="image">[Image: ${esc(alt)}]</p>`;
    }
    case 'sheetChart':
      return chartHtml(node);
    default:
      return inner() ? `<div>${inner()}</div>` : '';
  }
}

const CHART_TYPES: Record<string, string> = {
  column: 'Column chart',
  bar: 'Bar chart',
  line: 'Line chart',
  area: 'Area chart',
  scatter: 'Scatter chart',
  pie: 'Pie chart',
  doughnut: 'Doughnut chart',
};

function chartLabel(node: PmNode): { chart: ExportChart | null; label: string } {
  const chart = (node.attrs?.chart as ExportChart | undefined) ?? null;
  const title = chart?.title || str(node.attrs?.title) || 'Chart';
  const kind = (chart && CHART_TYPES[chart.type]) || 'Chart';
  const from = chart?.sheetTitle ? ` from the spreadsheet "${chart.sheetTitle}"` : '';
  return { chart, label: `${kind}: ${title}${from}` };
}

/** A linked chart as its caption and data table (the values the chart drew). */
function chartHtml(node: PmNode): string {
  const { chart, label } = chartLabel(node);
  if (!chart || !chart.series.length) return `<p class="chart">[${esc(label)}]</p>`;
  const head = `<tr><th></th>${chart.series.map((s) => `<th>${esc(s.name)}</th>`).join('')}</tr>`;
  const rows = chart.categories
    .map(
      (c, i) =>
        `<tr><th>${esc(c)}</th>${chart.series
          .map((s) => `<td>${s.values[i] === null ? '' : esc(String(s.values[i]))}</td>`)
          .join('')}</tr>`,
    )
    .join('');
  return `<figure class="chart"><figcaption>${esc(label)}</figcaption><table>${head}${rows}</table></figure>`;
}

/** A standalone HTML file for a submission. */
export function submissionHtml(opts: {
  title: string;
  milestone: string;
  group: string;
  submittedBy: string;
  submittedAt: Date;
  body: PmNode;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(opts.title)} - ${esc(opts.milestone)}</title>
<style>
body { font-family: Arial, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; color: #111; }
header { border-bottom: 1px solid #ccc; margin-bottom: 1.5rem; padding-bottom: .5rem; color: #444; font-size: .9rem; }
pre { background: #f4f4f4; padding: .75rem; overflow-x: auto; }
blockquote { border-left: 3px solid #ccc; margin-left: 0; padding-left: 1rem; color: #444; }
table { border-collapse: collapse; width: 100%; margin: .5rem 0; }
td, th { border: 1px solid #bbb; padding: .25rem .5rem; vertical-align: top; }
th { background: #f3f4f6; }
ul.tasks { list-style: none; padding-left: 0; }
figure.chart { margin: 1rem 0; }
figure.chart figcaption { font-weight: bold; margin-bottom: .25rem; }
.page-break { break-after: page; page-break-after: always; border-top: 1px dashed #ccc; margin: 1rem 0; }
@media print { .page-break { border: 0; margin: 0; } }
</style>
</head>
<body>
<header>
<h1>${esc(opts.title)}</h1>
<div>Milestone: ${esc(opts.milestone)} | Group: ${esc(opts.group)}</div>
<div>Submitted by ${esc(opts.submittedBy)} on ${esc(opts.submittedAt.toISOString())}</div>
</header>
<main>
${nodeToHtml(opts.body)}
</main>
</body>
</html>
`;
}

const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'listItem',
  'taskItem',
  'blockquote',
  'codeBlock',
  'tableRow',
]);

/** Plain text of a document (for the AI assistant's context): one line per block. */
export function nodeToText(node: PmNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'collabImage') return `[Image: ${String(node.attrs?.alt ?? 'image')}]\n`;
  if (node.type === 'sheetChart') {
    const { chart, label } = chartLabel(node);
    if (!chart) return `[${label}]\n`;
    const lines = chart.categories.map(
      (c, i) =>
        `${c}: ${chart.series.map((s) => `${s.name} ${s.values[i] ?? 'blank'}`).join(', ')}`,
    );
    return `[${label}]\n${lines.join('\n')}\n`;
  }
  const inner = (node.content ?? []).map(nodeToText).join('');
  return BLOCK_TYPES.has(node.type) ? `${inner.trimEnd()}\n` : inner;
}
