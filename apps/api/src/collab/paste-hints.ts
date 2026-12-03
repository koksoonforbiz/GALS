/**
 * Source hints inside pasted HTML (Prompt 8, method "html_hint"). Browsers
 * rarely expose where copied text came from (docs/collab/CLIPBOARD_FINDINGS.md),
 * so these are guesses with a confidence, strongest first:
 *   0.9  a source address header (Windows CF_HTML "SourceURL:", "saved from url")
 *   0.8  a canonical / og:url / base address in the fragment
 *   0.5  most links point to one website (two or more links)
 *   0.4  a single absolute link
 *   0.3  images hosted on one website
 * Links to GALS itself and to the student's own machine are ignored. Plain
 * regular expressions only: the HTML is never rendered or executed.
 */
export interface HtmlHint {
  url: string | null;
  domain: string;
  title: string | null;
  confidence: number;
  via: 'source_header' | 'canonical' | 'links' | 'link' | 'images';
}

const MAX_HTML = 200_000;

export function normaliseDomain(host: string): string {
  return host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

/** http(s) URL -> { url, domain }, or null for anything else. */
export function parseWebUrl(raw: string): { url: string; domain: string } | null {
  const cleaned = raw.trim().replace(/&amp;/g, '&');
  if (!/^https?:\/\//i.test(cleaned)) return null;
  try {
    const u = new URL(cleaned);
    if (!u.hostname || !u.hostname.includes('.')) return null;
    u.hash = '';
    return { url: u.toString().slice(0, 2000), domain: normaliseDomain(u.hostname) };
  } catch {
    return null;
  }
}

function isIgnored(domain: string, ownHosts: string[]): boolean {
  if (domain === 'localhost' || /^(127\.|10\.|192\.168\.|\[?::1)/.test(domain)) return true;
  return ownHosts.some((h) => {
    const d = normaliseDomain(h);
    return domain === d || domain.endsWith(`.${d}`);
  });
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? null) : null;
}

function decodeText(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function htmlSourceHints(htmlIn: string, ownHosts: string[] = []): HtmlHint | null {
  if (!htmlIn) return null;
  const html = htmlIn.slice(0, MAX_HTML);
  const ok = (raw: string | null | undefined) => {
    const p = raw ? parseWebUrl(raw) : null;
    return p && !isIgnored(p.domain, ownHosts) ? p : null;
  };
  const titleTag = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(html)?.[1];
  const ogTitle = [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map((m) => m[0])
    .find((t) => /property\s*=\s*["']og:title["']/i.test(t));
  const title = (ogTitle && attr(ogTitle, 'content')) || titleTag || null;
  const cleanTitle = title ? decodeText(title).slice(0, 300) : null;

  // 1. Source address headers some platforms put in the clipboard HTML.
  const header =
    /SourceURL:\s*(\S+)/i.exec(html)?.[1] ?? /saved from url=\(\d+\)(\S+?)\s*-->/i.exec(html)?.[1];
  const h = ok(header);
  if (h) return { ...h, title: cleanTitle, confidence: 0.9, via: 'source_header' };

  // 2. Canonical, og:url or base address inside the fragment.
  for (const m of html.matchAll(/<(link|meta|base)\b[^>]*>/gi)) {
    const tag = m[0];
    const kind = m[1]!.toLowerCase();
    let raw: string | null = null;
    if (kind === 'link' && /rel\s*=\s*["']?canonical/i.test(tag)) raw = attr(tag, 'href');
    else if (kind === 'meta' && /property\s*=\s*["']og:url["']/i.test(tag))
      raw = attr(tag, 'content');
    else if (kind === 'base') raw = attr(tag, 'href');
    const c = ok(raw);
    if (c) return { ...c, title: cleanTitle, confidence: 0.8, via: 'canonical' };
  }

  // 3. Absolute links: the website most of them point to.
  const linkDomains = new Map<string, number>();
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const p = ok(attr(m[0], 'href'));
    if (p) linkDomains.set(p.domain, (linkDomains.get(p.domain) ?? 0) + 1);
  }
  if (linkDomains.size) {
    const [domain, count] = [...linkDomains.entries()].sort((a, b) => b[1] - a[1])[0]!;
    return {
      url: null,
      domain,
      title: cleanTitle,
      confidence: count >= 2 ? 0.5 : 0.4,
      via: count >= 2 ? 'links' : 'link',
    };
  }

  // 4. Image hosts.
  const imgDomains = new Map<string, number>();
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const p = ok(attr(m[0], 'src'));
    if (p) imgDomains.set(p.domain, (imgDomains.get(p.domain) ?? 0) + 1);
  }
  if (imgDomains.size) {
    const [domain] = [...imgDomains.entries()].sort((a, b) => b[1] - a[1])[0]!;
    return { url: null, domain, title: cleanTitle, confidence: 0.3, via: 'images' };
  }
  return null;
}

/** GALS marker put on copies from the workspace (editor and chat). */
export interface GalsMarker {
  kind: 'document' | 'chat';
  id?: string;
  groupId?: string;
}

export function markerFromHtml(html: string): GalsMarker | null {
  const m = /<!--\s*gals-source:(\{[^>]{1,300}\})\s*-->/.exec(html ?? '');
  if (!m) return null;
  try {
    return parseMarker(JSON.parse(m[1]!));
  } catch {
    return null;
  }
}

export function parseMarker(v: unknown): GalsMarker | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.kind !== 'document' && o.kind !== 'chat') return null;
  const uuid = (x: unknown) =>
    typeof x === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)
      ? x
      : undefined;
  return { kind: o.kind, id: uuid(o.id), groupId: uuid(o.groupId) };
}
