/** Submission export: Yjs document to ProseMirror JSON and safe HTML; CSV preview parser. */
import * as Y from 'yjs';
import { fragmentToJson, nodeToHtml, nodeToText, submissionHtml } from './doc-export';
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
  it('keeps Google Docs style formatting with safe styles only (tables, colours, fonts, alignment, tasks, page breaks)', () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment('default');
    const p = new Y.XmlElement('paragraph');
    p.setAttribute('textAlign', 'center');
    const t = new Y.XmlText();
    t.insert(0, 'Red', {
      textStyle: { color: '#ff0000', fontFamily: 'Georgia, serif', fontSize: '18px' },
    });
    t.insert(3, ' evil', { textStyle: { color: 'red;background:url(x)', fontSize: '1e9px' } });
    t.insert(8, ' hl', { highlight: { color: '#fde047' } });
    t.insert(11, ' H2O', { subscript: {} });
    p.insert(0, [t]);
    const table = new Y.XmlElement('table');
    const row = new Y.XmlElement('tableRow');
    const th = new Y.XmlElement('tableHeader');
    th.setAttribute('colspan', 2 as unknown as string);
    const thp = new Y.XmlElement('paragraph');
    const tht = new Y.XmlText();
    tht.insert(0, 'Quarter');
    thp.insert(0, [tht]);
    th.insert(0, [thp]);
    row.insert(0, [th]);
    table.insert(0, [row]);
    const tasks = new Y.XmlElement('taskList');
    const item = new Y.XmlElement('taskItem');
    item.setAttribute('checked', true as unknown as string);
    const ip = new Y.XmlElement('paragraph');
    const it2 = new Y.XmlText();
    it2.insert(0, 'Done');
    ip.insert(0, [it2]);
    item.insert(0, [ip]);
    tasks.insert(0, [item]);
    const brk = new Y.XmlElement('pageBreak');
    frag.insert(0, [p, table, tasks, brk]);
    const html = nodeToHtml(fragmentToJson(frag));
    expect(html).toContain('<p style="text-align:center">');
    expect(html).toContain(
      `<span style="color:#ff0000;font-family:Georgia, serif;font-size:18px">Red</span>`,
    );
    expect(html).not.toContain('url(');
    expect(html).not.toContain('1e9px');
    expect(html).toContain('<mark style="background-color:#fde047"> hl</mark>');
    expect(html).toContain('<sub> H2O</sub>');
    expect(html).toContain('<table><tr><th colspan="2"><p>Quarter</p></th></tr></table>');
    expect(html).toContain('<li class="task">&#9745; <p>Done</p></li>');
    expect(html).toContain('<div class="page-break"></div>');
  });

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

  it('a linked spreadsheet chart exports from its saved copy: caption and data table, escaped and capped', () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment('default');
    const chart = new Y.XmlElement('sheetChart');
    chart.setAttribute('linkId', 'L1');
    chart.setAttribute('title', 'Fallback');
    // A forged chart attribute in the node itself is ignored.
    chart.setAttribute('chart', { title: '<script>' } as unknown as string);
    const orphan = new Y.XmlElement('sheetChart');
    orphan.setAttribute('linkId', 'missing');
    orphan.setAttribute('title', 'Old chart');
    frag.insert(0, [chart, orphan]);
    doc.getMap('chartSnapshots').set('L1', {
      look: { title: 'Revenue <b>', type: 'column' },
      data: {
        categories: ['Q1', 'Q2'],
        series: [
          { name: 'Revenue', values: [120, 'x'] },
          ...Array.from({ length: 12 }, (_, i) => ({ name: `S${i}`, values: [i, i] })),
        ],
      },
      sheetTitle: 'Budget',
    });
    const json = fragmentToJson(frag);
    const html = nodeToHtml(json);
    expect(html).toContain(
      '<figure class="chart"><figcaption>Column chart: Revenue &lt;b&gt; from the spreadsheet &quot;Budget&quot;</figcaption>',
    );
    expect(html).toContain('<tr><th>Q1</th><td>120</td>');
    expect(html).toContain('<tr><th>Q2</th><td></td>');
    expect(html).not.toContain('<script>');
    expect((html.match(/<th>S\d+<\/th>/g) ?? []).length).toBe(7);
    expect(html).toContain('<p class="chart">[Chart: Old chart]</p>');
    const text = nodeToText(json);
    expect(text).toContain('[Column chart: Revenue <b> from the spreadsheet "Budget"]');
    expect(text).toContain('Q1: Revenue 120, S0 0');
    expect(text).toContain('Q2: Revenue blank');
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
