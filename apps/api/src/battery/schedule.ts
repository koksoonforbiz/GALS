/**
 * The state of each battery occasion for one learner (pure; unit-tested).
 *
 *   PRE, POST_IMMEDIATE  course gates (kind BATTERY): available when the gate
 *                        is the next step of the course sequence.
 *   R_DELAYED, T_NEAR    a window after the POST_IMMEDIATE submit
 *                        (default day 7 to day 14), not gated: the course is done.
 *
 * An attempt that was started can always be resumed, even after its window
 * closes, so nothing a learner wrote is lost; a new start needs the window.
 */
import type { BatteryConfig, BatteryOccasionStatus, BatteryRole } from '@ats/shared';

export interface GateStepLike {
  occasion: string | null;
  done: boolean;
  next: boolean;
  label: string;
}

export interface AttemptLike {
  status: 'IN_PROGRESS' | 'SUBMITTED' | 'SCORED';
  submittedAt: Date | null;
}

export const BATTERY_REASON = {
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  PREVIOUS_STEP: 'PREVIOUS_STEP',
  KEPT_OLD_PRE_TEST: 'KEPT_OLD_PRE_TEST',
  OPENED_BY_STAFF: 'OPENED_BY_STAFF',
  AFTER_POST_TEST: 'AFTER_POST_TEST',
  WINDOW_NOT_OPEN: 'WINDOW_NOT_OPEN',
  WINDOW_CLOSED: 'WINDOW_CLOSED',
  ALREADY_SUBMITTED: 'ALREADY_SUBMITTED',
} as const;

const DAY = 24 * 3600 * 1000;

export function occasionStatus(input: {
  role: BatteryRole;
  cfg: BatteryConfig;
  legacy: boolean;
  /** the learner's course steps (all gates), from CourseGateService.studentSteps */
  steps: GateStepLike[];
  /** battery gate steps by occasion */
  gate: GateStepLike | undefined;
  attempt: AttemptLike | undefined;
  postAttempt: AttemptLike | undefined;
  now: Date;
}): BatteryOccasionStatus {
  const { role, cfg, attempt } = input;
  if (attempt && attempt.status !== 'IN_PROGRESS') return { role, state: 'submitted' };

  if (role === 'PRE' || role === 'POST_IMMEDIATE') {
    if (role === 'PRE' && input.legacy)
      return {
        role,
        state: 'not_applicable',
        reasonCode: BATTERY_REASON.KEPT_OLD_PRE_TEST,
        reason: 'You already took the knowledge check at the start of the course.',
      };
    if (attempt) return { role, state: 'in_progress' };
    const g = input.gate;
    if (!g)
      return {
        role,
        state: 'locked',
        reasonCode: BATTERY_REASON.NOT_CONFIGURED,
        reason: 'This knowledge check is not set up for this course.',
      };
    if (g.done)
      return {
        role,
        state: 'not_applicable',
        reasonCode: BATTERY_REASON.OPENED_BY_STAFF,
        reason: 'Your teacher has opened the next step for you.',
      };
    if (!g.next) {
      const blocker = input.steps.find((s) => s.next);
      return {
        role,
        state: 'locked',
        reasonCode: BATTERY_REASON.PREVIOUS_STEP,
        reason: blocker
          ? `Complete “${blocker.label}” first.`
          : 'Complete the earlier steps first.',
      };
    }
    return { role, state: 'available' };
  }

  // R_DELAYED and T_NEAR: a window after the post-test.
  if (attempt) return { role, state: 'in_progress' };
  const post = input.postAttempt;
  if (!post || post.status === 'IN_PROGRESS' || !post.submittedAt)
    return {
      role,
      state: 'locked',
      reasonCode: BATTERY_REASON.AFTER_POST_TEST,
      reason: 'This opens after the end-of-course knowledge check.',
    };
  const w = cfg.delayedWindow;
  const opensAt = new Date(post.submittedAt.getTime() + w.fromDays * DAY);
  const closesAt = new Date(post.submittedAt.getTime() + w.toDays * DAY);
  const times = { opensAt: opensAt.toISOString(), closesAt: closesAt.toISOString() };
  if (input.now < opensAt)
    return { role, state: 'not_yet_open', reasonCode: BATTERY_REASON.WINDOW_NOT_OPEN, ...times };
  if (input.now >= closesAt)
    return { role, state: 'closed', reasonCode: BATTERY_REASON.WINDOW_CLOSED, ...times };
  return { role, state: 'available', ...times };
}

/** The occasions a study has, in course order. */
export function studyRoles(cfg: BatteryConfig): BatteryRole[] {
  return cfg.tNear.enabled
    ? ['PRE', 'POST_IMMEDIATE', 'R_DELAYED', 'T_NEAR']
    : ['PRE', 'POST_IMMEDIATE', 'R_DELAYED'];
}
