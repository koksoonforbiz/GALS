/**
 * Unit tests for the assistant's lesson scope ("choose slides"): sub-section
 * outline, scope classification and the text sent to the assistant. Runs
 * under the Playwright test runner with no browser and no stack, on the real
 * prompting-course slides (docs/process-mining/course_slides.html).
 *
 *   pnpm exec playwright test e2e/lesson-scope.unit.spec.ts
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import type { LessonDocument, LessonSlide } from '@ats/shared';
import {
  buildLessonOutline,
  buildScope,
  composeScopeText,
  describeScope,
  quickPickKeys,
  sectionEligibleKeys,
  type LessonOutline,
} from '../apps/web/src/components/interactive-lesson/lessonScope';

interface RawSession {
  id: number;
  title: string;
  slides: Array<Record<string, unknown>>;
}

/** Session N of the course HTML as a LessonDocument (keys s<N>-<index>). */
function session(n: number): Pick<LessonDocument, 'session' | 'slides'> {
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'docs', 'process-mining', 'course_slides.html'),
    'utf8',
  );
  const m = html.match(/const COURSE\s*=\s*(\[[\s\S]*?\]);\s*\n/);
  if (!m) throw new Error('COURSE not found');
  const course = vm.runInNewContext(m[1]) as RawSession[];
  const raw = course.find((s) => s.id === n)!;
  const slides = raw.slides.map(
    (s, i) => ({ ...s, key: `s${n}-${i}`, contentHash: 'x' }) as unknown as LessonSlide,
  );
  return {
    session: { id: n, title: raw.title, covers: '', bigq: '', core: [], appendix: false },
    slides,
  };
}

/** Small hand-made lesson, including a transfer task. */
function tiny(): LessonOutline {
  const s = (key: string, t: string, extra: Record<string, unknown> = {}) =>
    ({ key, t, contentHash: 'x', ...extra }) as unknown as LessonSlide;
  return buildLessonOutline('item-1', {
    session: { id: 9, title: 'Tiny topic', covers: '', bigq: '', core: [], appendix: false },
    slides: [
      s('k0', 'objectives', { html: '<p>Goals of the lesson here.</p>' }),
      s('k1', 'theory', { heading: '9.1 First idea', html: '<p>First idea body text.</p>' }),
      s('k2', 'figure', { caption: 'A figure about the first idea.' }),
      s('k3', 'theory', { heading: '9.2 Second idea', html: '<p>Second idea body.</p>' }),
      s('k4', 'mcq', { q: 'Which is right?' }),
      s('k5', 'check', { q: 'Explain the second idea.' }),
      s('k6', 'reflect', { prompt: 'What did you learn?' }),
      s('k7', 'transfer', { box: 'Transfer task', scenario: 'New scenario.' }),
    ],
  });
}

test('session 1: numbered theory slides open sub-sections, the tail is grouped by type', () => {
  const o = buildLessonOutline('s1', session(1));
  expect(o.sections.map((x) => x.title)).toEqual([
    'Getting started',
    '1.1 Generation is sampling, one token at a time',
    '1.2 Tokens: how text becomes numbers',
    '1.3 The context window: capacity, cost, and position',
    '1.4 Budgeting context deliberately',
    expect.stringMatching(/^1\.5 Where an assistant comes from/),
    'Review and check',
    'Exercises and labs',
    'Wrap-up',
  ]);
  // The figure and checkpoint after "1.1" belong to it.
  const s11 = o.sections[1]!;
  expect(s11.slideKeys).toEqual(['s1-3', 's1-4', 's1-5']);
  // Every slide is in exactly one section, in order.
  expect(o.sections.flatMap((x) => x.slideKeys)).toEqual(o.slides.map((s) => s.key));
});

test('slide text never includes reference answers or reveals', () => {
  const doc = session(1);
  const o = buildLessonOutline('s1', doc);
  for (const raw of doc.slides) {
    const reveal = typeof raw.reveal === 'string' ? raw.reveal.replace(/<[^>]+>/g, ' ').trim() : '';
    if (reveal.length < 40) continue;
    const text = o.slides.find((s) => s.key === raw.key)!.text;
    expect(text).not.toContain(reveal.slice(0, 40));
  }
});

test('quick picks: this slide, this sub-section, slides so far, whole topic', () => {
  const o = tiny();
  expect(quickPickKeys(o, 'slide', 'k4')).toEqual(['k4']);
  expect(quickPickKeys(o, 'subsection', 'k4')).toEqual(['k3', 'k4']);
  expect(quickPickKeys(o, 'so-far', 'k2')).toEqual(['k0', 'k1', 'k2']);
  // The transfer task is never part of a scope.
  expect(quickPickKeys(o, 'topic', 'k0')).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
  expect(quickPickKeys(o, 'slide', 'k7')).toEqual([]);
  expect(sectionEligibleKeys(o, o.sections.find((x) => x.kind === 'transfer')!.id)).toEqual([]);
});

test('describeScope names what was picked', () => {
  const o = tiny();
  expect(describeScope(o, ['k4'], 'k4')).toMatchObject({ kind: 'slide', label: 'Slide 5: Mcq' });
  expect(describeScope(o, ['k3', 'k4'], 'k0')).toMatchObject({
    kind: 'subsection',
    label: '9.2 Second idea',
    sectionIds: ['sub-9.2'],
  });
  expect(describeScope(o, ['k1', 'k2', 'k3', 'k4'], 'k0')).toMatchObject({
    kind: 'subsections',
    label: '2 sub-sections',
  });
  expect(describeScope(o, ['k0', 'k1', 'k2'], 'k2')).toMatchObject({
    kind: 'so-far',
    label: 'Slides 1 to 3',
  });
  expect(describeScope(o, ['k2', 'k3'], 'k0')).toMatchObject({
    kind: 'slides',
    label: 'Slides 3 to 4',
  });
  expect(describeScope(o, ['k0', 'k4'], 'k6')).toMatchObject({ kind: 'slides', label: '2 slides' });
  // Whole topic, even when the transfer task is asked for too (it is dropped).
  expect(
    describeScope(
      o,
      o.slides.map((s) => s.key),
      'k0',
    ),
  ).toMatchObject({
    kind: 'topic',
    label: 'Whole topic: Tiny topic',
  });
  expect(describeScope(o, ['k7'], 'k7')).toBeNull();
  expect(describeScope(o, [], 'k0')).toBeNull();
});

test('composed text: header, section headings, slide labels, lesson order', () => {
  const o = tiny();
  const { text, truncated, included } = composeScopeText(o, ['k4', 'k1', 'k2'], 'Mixed');
  expect(truncated).toBe(false);
  expect(included).toEqual(['k1', 'k2', 'k4']);
  expect(text.startsWith('Topic: Tiny topic\nSelected: Mixed')).toBe(true);
  expect(text.indexOf('## 9.1 First idea')).toBeLessThan(text.indexOf('[Slide 2: 9.1 First idea]'));
  expect(text.indexOf('[Slide 3: Figure]')).toBeLessThan(text.indexOf('## 9.2 Second idea'));
  expect(text).toContain('Which is right?');
  expect(text).not.toContain('New scenario');
});

test('long scopes stop at the cap on a slide boundary and say so', () => {
  const o = buildLessonOutline('s1', session(1));
  const all = quickPickKeys(o, 'topic', null);
  const { text, truncated, included } = composeScopeText(o, all, 'x', 3_000);
  expect(truncated).toBe(true);
  expect(text.length).toBeLessThanOrEqual(3_000);
  expect(included.length).toBeGreaterThan(0);
  expect(included.length).toBeLessThan(all.length);
  // The whole of session 1 fits under the real cap.
  const full = buildScope(o, all, 's1-5')!;
  expect(full.scope).toMatchObject({ kind: 'topic', truncated: false });
  expect(full.scope.slideKeys).toHaveLength(all.length);
});

test('buildScope: "this slide" follows the slide on screen, hand-picked scopes do not', () => {
  const o = tiny();
  expect(buildScope(o, ['k4'], 'k4', { followsCurrent: true })!.scope.followsCurrent).toBe(true);
  expect(buildScope(o, ['k3', 'k4'], 'k4', { followsCurrent: true })!.scope.followsCurrent).toBe(
    false,
  );
  expect(buildScope(o, ['k4'], 'k4')!.scope.followsCurrent).toBe(false);
});

test('every course session builds an outline that covers all slides', () => {
  for (let n = 1; n <= 9; n++) {
    let doc: ReturnType<typeof session>;
    try {
      doc = session(n);
    } catch {
      continue;
    }
    const o = buildLessonOutline(`s${n}`, doc);
    expect(o.sections.flatMap((x) => x.slideKeys)).toEqual(doc.slides.map((s) => s.key));
    expect(new Set(o.sections.map((x) => x.id)).size).toBe(o.sections.length);
    const topic = buildScope(o, quickPickKeys(o, 'topic', null), null);
    expect(topic?.scope.kind).toBe('topic');
  }
});
