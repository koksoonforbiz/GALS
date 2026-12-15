/**
 * Question fields a student must not see while they can still answer:
 * which option is correct, model answers, rubrics, worked solutions and
 * grading instructions. Used by the student-facing reads of assessments and
 * attempts (pen-test fix, 15 December 2026).
 */
const ANSWER_KEY_FIELDS = [
  'correctOptionId',
  'correctAnswer',
  'explanation',
  'answerKey',
  'rubricJson',
  'gradingConfig',
  'provenance',
] as const;

/** A copy of the question without its answer key; options lose `isCorrect`. */
export function withoutAnswerKey<T extends object>(question: T): T {
  const copy: Record<string, unknown> = { ...(question as Record<string, unknown>) };
  for (const field of ANSWER_KEY_FIELDS) delete copy[field];
  if (Array.isArray(copy.options)) {
    copy.options = copy.options.map((o: unknown) => {
      if (!o || typeof o !== 'object') return o;
      const { isCorrect: _isCorrect, ...rest } = o as Record<string, unknown>;
      return rest;
    });
  }
  return copy as T;
}
