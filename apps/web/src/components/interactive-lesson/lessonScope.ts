import type { LessonDocument, LessonSlide, LessonSlideType } from '@ats/shared';
import { slidePlainText } from './slideText';

/**
 * Lesson scope: which slides of an interactive lesson the learner wants the
 * assistant (chat or a learning strategy) to work on. One slide, a hand-picked
 * set, one or more sub-sections, everything up to the current slide, or the
 * whole topic (one interactive lesson = one topic of the course).
 *
 * Sub-sections are derived from the lesson itself, since lessonJson has no
 * section field: a theory slide whose heading is numbered ("1.2 Tokens: …")
 * opens a sub-section, and the figures, checkpoints and quizzes after it
 * belong to it. Slides before the first numbered heading are "Getting
 * started"; the review, exercise and wrap-up slides at the end are grouped
 * by type.
 *
 * Pure module (no React, no runtime imports from @ats/shared): unit-tested
 * in e2e/lesson-scope.unit.spec.ts.
 */

export type SectionKind = 'intro' | 'subsection' | 'review' | 'practice' | 'wrapup' | 'transfer';

export interface OutlineSlide {
  key: string;
  index: number;
  /** Heading, box title or type name, without the slide number. */
  label: string;
  type: LessonSlideType;
  /** Plain text sent to the assistant (never reference answers or reveals). */
  text: string;
  sectionId: string;
  /** Transfer tasks are done without AI: never part of a scope. */
  noAi: boolean;
}

export interface OutlineSection {
  id: string;
  title: string;
  kind: SectionKind;
  slideKeys: string[];
}

export interface LessonOutline {
  itemId: string;
  topicTitle: string;
  slides: OutlineSlide[];
  sections: OutlineSection[];
}

export type ScopeKind = 'slide' | 'slides' | 'subsection' | 'subsections' | 'so-far' | 'topic';

export interface LessonScope {
  itemId: string;
  kind: ScopeKind;
  /** In lesson order. */
  slideKeys: string[];
  /** Sub-sections selected in full. */
  sectionIds: string[];
  /** Short description for the learner, e.g. "1.2 Tokens: how text becomes numbers". */
  label: string;
  /** Length of the text sent to the assistant. */
  chars: number;
  /** Text was cut at the length cap (later slides dropped). */
  truncated: boolean;
  /**
   * "This slide" quick pick: the scope belongs to the slide on screen and is
   * dropped when the learner moves on. Hand-picked scopes stay.
   */
  followsCurrent: boolean;
}

/** Same cap as the API's whole-lesson grounding (lessonContext). */
export const SCOPE_MAX_CHARS = 40_000;

const NUMBERED_HEADING = /^\d+(\.\d+)+\s/;

type TailKind = Exclude<SectionKind, 'intro' | 'subsection'>;

const TAIL_KIND: Partial<Record<LessonSlideType, TailKind>> = {
  misconceptions: 'review',
  concept: 'review',
  check: 'review',
  exercise: 'practice',
  task: 'practice',
  stretch: 'practice',
  selfscore: 'wrapup',
  reflect: 'wrapup',
  transfer: 'transfer',
};

const KIND_TITLE: Record<Exclude<SectionKind, 'subsection'>, string> = {
  intro: 'Getting started',
  review: 'Review and check',
  practice: 'Exercises and labs',
  wrapup: 'Wrap-up',
  transfer: 'Transfer task (no AI help)',
};

const stripTags = (h: unknown): string =>
  typeof h === 'string'
    ? h
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

/** Slide name without its number ("Title", a heading, a box title or the type). */
export function slideLabel(s: LessonSlide): string {
  if (s.t === 'title') return 'Title';
  return stripTags(s.heading) || stripTags(s.box) || s.t.charAt(0).toUpperCase() + s.t.slice(1);
}

export function buildLessonOutline(
  itemId: string,
  doc: Pick<LessonDocument, 'session' | 'slides'>,
): LessonOutline {
  const sections: OutlineSection[] = [];
  const slides: OutlineSlide[] = [];
  let current: OutlineSection | null = null;
  const used = new Map<string, number>();

  const open = (kind: SectionKind, title: string, base: string): OutlineSection => {
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    const section: OutlineSection = {
      id: n === 1 ? base : `${base}-${n}`,
      title,
      kind,
      slideKeys: [],
    };
    sections.push(section);
    return section;
  };

  doc.slides.forEach((s, index) => {
    const heading = stripTags(s.heading);
    const tail = TAIL_KIND[s.t];
    if (s.t === 'theory' && NUMBERED_HEADING.test(heading)) {
      current = open('subsection', heading, `sub-${heading.split(/\s/)[0]}`);
    } else if (tail) {
      if (!current || current.kind !== tail) current = open(tail, KIND_TITLE[tail], tail);
    } else if (!current) {
      current = open('intro', KIND_TITLE.intro, 'intro');
    }
    const section = current as OutlineSection;
    section.slideKeys.push(s.key);
    slides.push({
      key: s.key,
      index,
      label: slideLabel(s),
      type: s.t,
      text: slidePlainText(s),
      sectionId: section.id,
      noAi: s.t === 'transfer',
    });
  });

  // A lesson without numbered headings is one block, not "Getting started".
  if (sections.length && !sections.some((x) => x.kind === 'subsection')) {
    const intro = sections.find((x) => x.kind === 'intro');
    if (intro) intro.title = 'All slides';
  }

  return { itemId, topicTitle: doc.session.title, slides, sections };
}

/** Slides a scope may contain (everything except AI-free tasks). */
export function eligibleKeys(outline: LessonOutline): string[] {
  return outline.slides.filter((s) => !s.noAi).map((s) => s.key);
}

/** Keys of a section that a scope may contain. */
export function sectionEligibleKeys(outline: LessonOutline, sectionId: string): string[] {
  const byKey = new Map(outline.slides.map((s) => [s.key, s]));
  const section = outline.sections.find((x) => x.id === sectionId);
  return (section?.slideKeys ?? []).filter((k) => byKey.get(k) && !byKey.get(k)!.noAi);
}

/** Quick picks offered next to the slide list. */
export function quickPickKeys(
  outline: LessonOutline,
  pick: 'slide' | 'subsection' | 'so-far' | 'topic',
  currentKey: string | null,
): string[] {
  const cur = outline.slides.find((s) => s.key === currentKey) ?? null;
  switch (pick) {
    case 'slide':
      return cur && !cur.noAi ? [cur.key] : [];
    case 'subsection':
      return cur ? sectionEligibleKeys(outline, cur.sectionId) : [];
    case 'so-far':
      return cur
        ? outline.slides.filter((s) => s.index <= cur.index && !s.noAi).map((s) => s.key)
        : [];
    case 'topic':
      return eligibleKeys(outline);
  }
}

/** The section the slide on screen belongs to (for the "this sub-section" label). */
export function currentSection(
  outline: LessonOutline,
  currentKey: string | null,
): OutlineSection | null {
  const cur = outline.slides.find((s) => s.key === currentKey);
  return cur ? (outline.sections.find((x) => x.id === cur.sectionId) ?? null) : null;
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((k) => b.includes(k));

/** Classifies a set of slides and names it for the learner. */
export function describeScope(
  outline: LessonOutline,
  keys: string[],
  currentKey: string | null,
): { kind: ScopeKind; label: string; sectionIds: string[]; slideKeys: string[] } | null {
  const ok = new Set(eligibleKeys(outline));
  const slideKeys = outline.slides
    .filter((s) => keys.includes(s.key) && ok.has(s.key))
    .map((s) => s.key);
  if (!slideKeys.length) return null;

  const fullSections = outline.sections.filter((sec) => {
    const own = sectionEligibleKeys(outline, sec.id);
    return own.length > 0 && own.every((k) => slideKeys.includes(k));
  });
  const sectionIds = fullSections.map((x) => x.id);
  const fromSections = fullSections.flatMap((x) => sectionEligibleKeys(outline, x.id));
  const chosen = outline.slides.filter((s) => slideKeys.includes(s.key));
  const first = chosen[0]!;
  const last = chosen[chosen.length - 1]!;
  const contiguous = chosen.every((s, i) => i === 0 || s.index === chosen[i - 1]!.index + 1);

  if (sameSet(slideKeys, [...ok])) {
    return { kind: 'topic', label: `Whole topic: ${outline.topicTitle}`, sectionIds, slideKeys };
  }
  if (slideKeys.length === 1) {
    return {
      kind: 'slide',
      label: `Slide ${first.index + 1}: ${first.label}`,
      sectionIds,
      slideKeys,
    };
  }
  // One whole sub-section reads best by name; "slides so far" beats a count
  // of sub-sections when both fit (the first sections up to the slide on screen).
  const wholeSections = fullSections.length > 0 && sameSet(slideKeys, fromSections);
  if (wholeSections && fullSections.length === 1) {
    return { kind: 'subsection', label: fullSections[0]!.title, sectionIds, slideKeys };
  }
  const cur = outline.slides.find((s) => s.key === currentKey);
  if (cur && sameSet(slideKeys, quickPickKeys(outline, 'so-far', currentKey))) {
    return { kind: 'so-far', label: `Slides 1 to ${cur.index + 1}`, sectionIds, slideKeys };
  }
  if (wholeSections) {
    return {
      kind: 'subsections',
      label: `${fullSections.length} sub-sections`,
      sectionIds,
      slideKeys,
    };
  }
  return {
    kind: 'slides',
    label: contiguous
      ? `Slides ${first.index + 1} to ${last.index + 1}`
      : `${slideKeys.length} slides`,
    sectionIds,
    slideKeys,
  };
}

/**
 * The text the assistant receives for a set of slides: a short header, then
 * each slide under its section heading. Stops before the cap rather than
 * cutting a slide in half.
 */
export function composeScopeText(
  outline: LessonOutline,
  slideKeys: string[],
  label: string,
  maxChars = SCOPE_MAX_CHARS,
): { text: string; truncated: boolean; included: string[] } {
  const want = new Set(slideKeys);
  const sectionTitle = new Map(outline.sections.map((x) => [x.id, x.title]));
  let text = `Topic: ${outline.topicTitle}\nSelected: ${label}\n`;
  let lastSection: string | null = null;
  const included: string[] = [];
  let truncated = false;
  for (const s of outline.slides) {
    if (!want.has(s.key) || s.noAi || !s.text.trim()) continue;
    let block = '';
    if (s.sectionId !== lastSection) block += `\n## ${sectionTitle.get(s.sectionId) ?? ''}\n`;
    block += `\n[Slide ${s.index + 1}: ${s.label}]\n${s.text}\n`;
    if (text.length + block.length > maxChars) {
      truncated = true;
      break;
    }
    text += block;
    lastSection = s.sectionId;
    included.push(s.key);
  }
  return { text: text.trim(), truncated, included };
}

/** Everything the chatbot needs to adopt a set of slides as its context. */
export function buildScope(
  outline: LessonOutline,
  keys: string[],
  currentKey: string | null,
  opts: { followsCurrent?: boolean; maxChars?: number } = {},
): { scope: LessonScope; text: string } | null {
  const d = describeScope(outline, keys, currentKey);
  if (!d) return null;
  const { text, truncated, included } = composeScopeText(
    outline,
    d.slideKeys,
    d.label,
    opts.maxChars,
  );
  if (!included.length) return null;
  return {
    text,
    scope: {
      itemId: outline.itemId,
      kind: d.kind,
      slideKeys: d.slideKeys,
      sectionIds: d.sectionIds,
      label: d.label,
      chars: text.length,
      truncated,
      followsCurrent: Boolean(opts.followsCurrent) && d.kind === 'slide',
    },
  };
}

/** Rough word count for the picker footer. */
export function scopeWordCount(outline: LessonOutline, keys: string[]): number {
  const want = new Set(keys);
  return outline.slides
    .filter((s) => want.has(s.key) && !s.noAi)
    .reduce((n, s) => n + (s.text.trim() ? s.text.trim().split(/\s+/).length : 0), 0);
}
