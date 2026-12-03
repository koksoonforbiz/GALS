/**
 * Comment anchors (Prompt 6): the browser stores two Yjs relative positions
 * (encoded bytes). They must keep pointing at the same words after other
 * members edit before, inside and after the commented text, including edits
 * made on another replica and merged later.
 */
import * as Y from 'yjs';

function setup() {
  const a = new Y.Doc();
  const para = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  text.insert(0, 'The market size is large.');
  para.insert(0, [text]);
  a.getXmlFragment('default').insert(0, [para]);
  return { a, text };
}

function resolve(doc: Y.Doc, bytes: Uint8Array): number {
  const abs = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes), doc);
  if (!abs) throw new Error('anchor lost');
  return abs.index;
}

describe('comment anchors (Yjs relative positions)', () => {
  it('follow the commented words through edits on another replica', () => {
    const { a, text } = setup();
    const start = 'The '.length;
    const end = start + 'market size'.length;
    // What the browser sends to the API (base64 of these bytes).
    const startBytes = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, start));
    const endBytes = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, end, -1));

    // A teammate edits on their own replica: before, inside and after the anchor.
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const bText = (b.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
    bText.insert(0, 'In 2026, ');
    bText.insert('In 2026, The market'.length, ' (global)');
    bText.insert(bText.length, ' Very large.');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));

    const s = resolve(a, startBytes);
    const e = resolve(a, endBytes);
    expect(text.toString().slice(s, e)).toBe('market (global) size');
    // The other replica resolves the same anchor to the same words.
    expect(bText.toString().slice(resolve(b, startBytes), resolve(b, endBytes))).toBe(
      'market (global) size',
    );
  });
});
