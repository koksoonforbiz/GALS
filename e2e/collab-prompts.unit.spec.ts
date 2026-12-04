/**
 * Collaborative project course, Prompt 10 (integration point I14): the
 * learner prompts read the course id from the URL. The collab workspace URL
 * now counts too, so the individual progress check there belongs to the
 * collab course. Lesson URLs are read exactly as before.
 *
 *   pnpm exec playwright test e2e/collab-prompts.unit.spec.ts
 */
import { test, expect } from '@playwright/test';
import { currentCourseId } from '../apps/web/src/lib/capture/learnerPrompts';

const C = '60e2d976-0000-4000-8000-000000000001';

test('lesson and course URLs: unchanged', () => {
  expect(currentCourseId(`/student/courses/${C}`)).toBe(C);
  expect(currentCourseId(`/student/courses/${C}/lessons/x`)).toBe(C);
  expect(currentCourseId(`/teacher/courses/${C}`)).toBe(C);
});

test('the collab workspace and course home URLs give the collab course', () => {
  expect(currentCourseId(`/student/collab/${C}/groups/${C.replace('0001', '0002')}`)).toBe(C);
  expect(currentCourseId(`/student/collab/${C}`)).toBe(C);
});

test('other pages: no course from the URL (no session storage in this runner)', () => {
  expect(currentCourseId('/student')).toBeNull();
  expect(currentCourseId('/student/collab/not-a-uuid')).toBeNull();
});
