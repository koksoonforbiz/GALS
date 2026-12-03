/** Paste sources (Prompt 8): HTML hints and markers, with clipboard-style fixtures, and timing. */
import {
  htmlSourceHints,
  markerFromHtml,
  normaliseDomain,
  parseMarker,
  parseWebUrl,
} from './paste-hints';
import { bestPasteMatch } from './ai-match';

const WIKIPEDIA = `<meta charset='utf-8'><span style="color: rgb(32, 33, 34);">Singapore is a sovereign <a href="https://en.wikipedia.org/wiki/Island_country" title="Island country">island country</a> and <a href="https://en.wikipedia.org/wiki/City-state" title="City-state">city-state</a> in maritime <a href="https://en.wikipedia.org/wiki/Southeast_Asia">Southeast Asia</a>.<sup><a href="https://en.wikipedia.org/wiki/Singapore#cite_note-1">[1]</a></sup></span>`;
const CF_HTML = `Version:0.9\r\nStartHTML:0000000105\r\nEndHTML:0000000247\r\nSourceURL:https://www.straitstimes.com/singapore/housing-prices-2026?utm=x#top\r\n<html><body><!--StartFragment--><p>Prices rose 3 per cent.</p><!--EndFragment--></body></html>`;
const NEWS_ONE_LINK = `<p>Retail sales fell, <a href="https://www.channelnewsasia.com/business/retail-123">CNA reported</a>.</p>`;
const OG = `<meta property="og:url" content="https://example.org/report/2026"><meta property="og:title" content="Annual &amp; quarterly report"><p>Revenue grew.</p>`;
const IMAGES_ONLY = `<p>Chart below</p><img src="https://upload.wikimedia.org/wikipedia/commons/a/ab/Chart.png">`;
const GOOGLE_DOCS = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><p dir="ltr"><span>Our group plan for the store.</span></p></b>`;
const RELATIVE = `<p>See <a href="/wiki/Thing">thing</a> and <a href="#x">here</a>.</p>`;

describe('paste source hints in clipboard HTML', () => {
  it('a source address header (Windows CF_HTML) is the strongest hint', () => {
    expect(htmlSourceHints(CF_HTML)).toEqual({
      url: 'https://www.straitstimes.com/singapore/housing-prices-2026?utm=x',
      domain: 'straitstimes.com',
      title: null,
      confidence: 0.9,
      via: 'source_header',
    });
  });

  it('og:url and og:title', () => {
    expect(htmlSourceHints(OG)).toMatchObject({
      url: 'https://example.org/report/2026',
      domain: 'example.org',
      title: 'Annual & quarterly report',
      confidence: 0.8,
      via: 'canonical',
    });
  });

  it('Wikipedia-style fragment: most links point to one website (domain only)', () => {
    expect(htmlSourceHints(WIKIPEDIA)).toMatchObject({
      url: null,
      domain: 'en.wikipedia.org',
      confidence: 0.5,
      via: 'links',
    });
  });

  it('a single absolute link is a weaker hint; images weaker still', () => {
    expect(htmlSourceHints(NEWS_ONE_LINK)).toMatchObject({
      domain: 'channelnewsasia.com',
      confidence: 0.4,
      via: 'link',
    });
    expect(htmlSourceHints(IMAGES_ONLY)).toMatchObject({
      domain: 'upload.wikimedia.org',
      confidence: 0.3,
      via: 'images',
    });
  });

  it('no usable hint: Google Docs fragment, relative links, own host, local and script links', () => {
    expect(htmlSourceHints(GOOGLE_DOCS)).toBeNull();
    expect(htmlSourceHints(RELATIVE)).toBeNull();
    expect(
      htmlSourceHints('<a href="https://gals.smu.edu.sg/student/x">x</a>', ['gals.smu.edu.sg']),
    ).toBeNull();
    expect(
      htmlSourceHints('<a href="http://localhost:5173/a">a</a><a href="javascript:alert(1)">b</a>'),
    ).toBeNull();
    expect(htmlSourceHints('')).toBeNull();
  });

  it('domains and addresses are normalised; only http(s) accepted', () => {
    expect(normaliseDomain('WWW.Example.COM.')).toBe('example.com');
    expect(parseWebUrl('ftp://x.org/a')).toBeNull();
    expect(parseWebUrl('https://a.b.org/p?q=1&amp;r=2#frag')).toEqual({
      url: 'https://a.b.org/p?q=1&r=2',
      domain: 'a.b.org',
    });
  });

  it('GALS markers: from the custom clipboard type or the HTML comment; anything else ignored', () => {
    const id = '3f1c6c2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
    expect(markerFromHtml(`<!--gals-source:{"kind":"document","id":"${id}"}--><p>x</p>`)).toEqual({
      kind: 'document',
      id,
      groupId: undefined,
    });
    expect(parseMarker({ kind: 'chat', groupId: id })).toEqual({
      kind: 'chat',
      id: undefined,
      groupId: id,
    });
    expect(parseMarker({ kind: 'evil' })).toBeNull();
    expect(parseMarker('nope')).toBeNull();
  });

  it('timing: a 5,000-character paste is resolved in well under 100 ms (hints and 200 AI replies)', () => {
    const para =
      'Revenue rose while operating expenses grew faster, so net income fell in the year. ';
    const text = para.repeat(Math.ceil(5000 / para.length)).slice(0, 5000);
    const html = `<p>${text}</p>` + WIKIPEDIA.repeat(20);
    const replies = Array.from({ length: 200 }, (_, i) => ({
      id: String(i),
      content:
        `Reply ${i}: ` +
        'Different words about cloud storage buckets and access rules for teams. '.repeat(28),
    }));
    const start = performance.now();
    htmlSourceHints(html);
    bestPasteMatch(text, replies);
    expect(performance.now() - start).toBeLessThan(100);
  });
});
