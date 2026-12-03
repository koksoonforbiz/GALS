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

/** Y.XmlFragment (the Tiptap Collaboration field) to ProseMirror JSON. */
export function fragmentToJson(fragment: Y.XmlFragment): PmNode {
  return { type: 'doc', content: childrenToJson(fragment.toArray()) };
}

function childrenToJson(children: Array<Y.XmlElement | Y.XmlText | Y.XmlHook>): PmNode[] {
  const out: PmNode[] = [];
  for (const child of children) {
    if (child instanceof Y.XmlElement) {
      const attrs = child.getAttributes() as Record<string, unknown>;
      const node: PmNode = { type: child.nodeName };
      if (Object.keys(attrs).length) node.attrs = attrs;
      const content = childrenToJson(child.toArray());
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
      return `<p>${inner()}</p>`;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2) || 2));
      return `<h${level}>${inner()}</h${level}>`;
    }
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
    default:
      return inner() ? `<div>${inner()}</div>` : '';
  }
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

const BLOCK_TYPES = new Set(['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock']);

/** Plain text of a document (for the AI assistant's context): one line per block. */
export function nodeToText(node: PmNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'collabImage') return `[Image: ${String(node.attrs?.alt ?? 'image')}]\n`;
  const inner = (node.content ?? []).map(nodeToText).join('');
  return BLOCK_TYPES.has(node.type) ? `${inner.trimEnd()}\n` : inner;
}
