/** Submission export: Yjs document to ProseMirror JSON and safe HTML; CSV preview parser. */
import * as Y from 'yjs';
import { fragmentToJson, nodeToHtml, submissionHtml } from './doc-export';
import { parseCsv } from './collab-preview.service';

function sampleDoc(): Y.Doc {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment('default');
  const h = new Y.XmlElement('heading');
  h.setAttribute('level', 2 as unknown as string);
  const ht = new Y.XmlText();
  ht.insert(0, 'Plan <draft>');
  h.insert(0, [ht]);
  const p = new Y.XmlElement('paragraph');
  const pt = new Y.XmlText();
  pt.insert(0, 'Bold ', { bold: {} });
  pt.insert(5, 'link', { link: { href: 'https://example.org/a?b=1&c=2' } });
  pt.insert(9, ' bad', { link: { href: 'javascript:alert(1)' } });
  p.insert(0, [pt]);
  const ul = new Y.XmlElement('bulletList');
  const li = new Y.XmlElement('listItem');
  const lip = new Y.XmlElement('paragraph');
  const lit = new Y.XmlText();
  lit.insert(0, 'item');
  lip.insert(0, [lit]);
  li.insert(0, [lip]);
  ul.insert(0, [li]);
  frag.insert(0, [h, p, ul]);
  return doc;
}

describe('submission export', () => {
  it('converts the Tiptap fragment to ProseMirror JSON', () => {
    const json = fragmentToJson(sampleDoc().getXmlFragment('default'));
    expect(json.type).toBe('doc');
    expect(json.content?.map((n) => n.type)).toEqual(['heading', 'paragraph', 'bulletList']);
    expect(json.content?.[0]?.attrs).toEqual({ level: 2 });
    expect(json.content?.[1]?.content?.[0]).toEqual({
      type: 'text',
      text: 'Bold ',
      marks: [{ type: 'bold' }],
    });
  });

  it('renders HTML with escaped text, safe links only, and structure kept', () => {
    const html = nodeToHtml(fragmentToJson(sampleDoc().getXmlFragment('default')));
    expect(html).toContain('<h2>Plan &lt;draft&gt;</h2>');
    expect(html).toContain('<strong>Bold </strong>');
    expect(html).toContain(
      '<a href="https://example.org/a?b=1&amp;c=2" rel="noopener noreferrer">link</a>',
    );
    expect(html).not.toContain('javascript:');
    expect(html).toContain(' bad');
    expect(html).toContain('<ul><li><p>item</p></li></ul>');
  });

  it('wraps a standalone file with the milestone, group and submitter', () => {
    const file = submissionHtml({
      title: 'Report <1>',
      milestone: 'Final',
      group: 'Group A',
      submittedBy: 'Ana',
      submittedAt: new Date('2026-12-03T10:00:00Z'),
      body: { type: 'doc', content: [] },
    });
    expect(file.startsWith('<!doctype html>')).toBe(true);
    expect(file).toContain('<title>Report &lt;1&gt; - Final</title>');
    expect(file).toContain('Submitted by Ana on 2026-12-03T10:00:00.000Z');
    expect(file).not.toMatch(/<script/i);
  });

  it('an empty document exports cleanly', () => {
    expect(nodeToHtml(fragmentToJson(new Y.Doc().getXmlFragment('default')))).toBe('');
  });
});

describe('CSV preview parser', () => {
  it('handles quotes, escaped quotes, commas inside quotes and CRLF; counts rows past the limit', () => {
    const csv = 'name,note\r\n"Smith, J","said ""hi"""\r\nLee,ok\r\nTan,last\r\n';
    const { rows, total } = parseCsv(csv, 2);
    expect(rows).toEqual([
      ['name', 'note'],
      ['Smith, J', 'said "hi"'],
    ]);
    expect(total).toBe(4);
  });
});
