/**
 * Collaborative project course, Prompt 9: capture overrides and authors in
 * view. Runs under the Playwright test runner with no browser and no stack.
 *
 *   pnpm exec playwright test e2e/collab-capture.unit.spec.ts
 *
 * Regression: with no overrides (every existing course, and anywhere outside
 * the collab workspace) the webcam keeps 800 kbit/s and no lean snapshot or
 * mask is active.
 */
import { test, expect } from '@playwright/test';
import * as Y from 'yjs';
import {
  clearCaptureOverrides,
  getCaptureOverrides,
  requestReplaySnapshot,
  setCaptureOverrides,
  webcamBitsPerSecond,
} from '../apps/web/src/lib/recording/captureOverrides';
import {
  authorsInView,
  charsByClient,
} from '../apps/web/src/features/collab/workspace/viewportCapture';

const DEFAULT_BPS = 800_000; // useWebcamRecording.ts VIDEO_BITS_PER_SECOND

test.describe('capture overrides (I9)', () => {
  test.afterEach(() => clearCaptureOverrides());

  test("defaults: today's values when nothing is set", () => {
    expect(getCaptureOverrides()).toEqual({});
    expect(webcamBitsPerSecond(DEFAULT_BPS)).toBe(DEFAULT_BPS);
    expect(getCaptureOverrides().snapshotIntervalMs).toBeUndefined();
    expect(getCaptureOverrides().maskSelector).toBeUndefined();
    // No window in this runner, and no lean mode: asking for a snapshot does nothing.
    expect(() => requestReplaySnapshot('collab-switch')).not.toThrow();
  });

  test('the collab workspace sets them; leaving clears them', () => {
    setCaptureOverrides({
      webcamBitsPerSecond: 400_000,
      snapshotIntervalMs: 10_000,
      maskSelector: '[data-replay-mask]',
    });
    expect(webcamBitsPerSecond(DEFAULT_BPS)).toBe(400_000);
    expect(getCaptureOverrides()).toMatchObject({ snapshotIntervalMs: 10_000 });
    clearCaptureOverrides();
    expect(webcamBitsPerSecond(DEFAULT_BPS)).toBe(DEFAULT_BPS);
    expect(getCaptureOverrides()).toEqual({});
  });

  test('a bad bitrate never replaces the default', () => {
    setCaptureOverrides({ webcamBitsPerSecond: 0 });
    expect(webcamBitsPerSecond(DEFAULT_BPS)).toBe(DEFAULT_BPS);
    setCaptureOverrides({ webcamBitsPerSecond: Number.NaN });
    expect(webcamBitsPerSecond(DEFAULT_BPS)).toBe(DEFAULT_BPS);
  });
});

test.describe('authors in view (COLLAB_DOC_VIEWPORT)', () => {
  test('characters per author from the Yjs items, never the text', () => {
    // Two writers editing one paragraph, synced like the live editor.
    const a = new Y.Doc();
    const b = new Y.Doc();
    const sync = () => {
      Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
      Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    };
    const para = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    a.getXmlFragment('default').insert(0, [para]);
    para.insert(0, [text]);
    text.insert(0, 'Revenue grew. '); // 14 chars by a
    sync();
    const bText = (b.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
    bText.insert(bText.length, 'Costs grew faster.'); // 18 chars by b
    sync();
    text.delete(0, 8); // a removes "Revenue " (8 of its own)
    sync();

    const counts = new Map<number, number>();
    charsByClient(a.getXmlFragment('default').get(0), counts);
    expect(counts.get(a.clientID)).toBe(6);
    expect(counts.get(b.clientID)).toBe(18);

    const names = new Map([
      [a.clientID, 'Ana'],
      [b.clientID, 'Ben'],
    ]);
    const r = authorsInView(
      counts,
      (c) => names.get(c) ?? null,
      [
        { id: 'u-ana', name: 'Ana' },
        { id: 'u-ben', name: 'Ben' },
      ],
      'u-ana',
    );
    expect(r).toEqual({ authors: { 'u-ana': 6, 'u-ben': 18 }, own: 6, others: 18 });
  });

  test('an author who is not a current member is "unknown"', () => {
    const r = authorsInView(
      new Map([
        [1, 5],
        [2, 7],
      ]),
      (c) => (c === 1 ? 'Ana' : null),
      [{ id: 'u-ana', name: 'Ana' }],
      'u-ana',
    );
    expect(r).toEqual({ authors: { 'u-ana': 5, unknown: 7 }, own: 5, others: 7 });
  });
});
