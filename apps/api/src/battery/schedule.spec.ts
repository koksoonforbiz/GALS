import { DEFAULT_BATTERY_CONFIG } from '@ats/shared';
import { occasionStatus, studyRoles, type GateStepLike } from './schedule';

const cfg = DEFAULT_BATTERY_CONFIG;
const now = new Date('2026-12-20T10:00:00Z');
const DAY = 24 * 3600 * 1000;
const step = (occasion: string, done: boolean, next: boolean, label = occasion): GateStepLike => ({
  occasion,
  done,
  next,
  label,
});

const base = {
  cfg,
  legacy: false,
  steps: [] as GateStepLike[],
  gate: undefined,
  attempt: undefined,
  postAttempt: undefined,
  now,
};

describe('PRE and POST_IMMEDIATE (gated)', () => {
  it('is available when its gate is next, locked behind the next step otherwise', () => {
    const warmUp = step('T0', false, true, 'About you');
    const pre = step('PRE', false, false);
    expect(occasionStatus({ ...base, role: 'PRE', steps: [warmUp, pre], gate: pre })).toMatchObject(
      {
        state: 'locked',
        reasonCode: 'PREVIOUS_STEP',
        reason: 'Complete “About you” first.',
      },
    );
    const preNext = step('PRE', false, true);
    expect(occasionStatus({ ...base, role: 'PRE', steps: [preNext], gate: preNext }).state).toBe(
      'available',
    );
  });

  it('is in progress once started, submitted once submitted', () => {
    const g = step('POST_IMMEDIATE', false, false);
    const ip = { status: 'IN_PROGRESS' as const, submittedAt: null };
    const done = { status: 'SUBMITTED' as const, submittedAt: now };
    expect(occasionStatus({ ...base, role: 'POST_IMMEDIATE', gate: g, attempt: ip }).state).toBe(
      'in_progress',
    );
    expect(occasionStatus({ ...base, role: 'POST_IMMEDIATE', gate: g, attempt: done }).state).toBe(
      'submitted',
    );
  });

  it('is not applicable to learners who kept the old pre-test, or when staff opened the gate', () => {
    const g = step('PRE', true, false);
    expect(occasionStatus({ ...base, role: 'PRE', legacy: true, gate: g })).toMatchObject({
      state: 'not_applicable',
      reasonCode: 'KEPT_OLD_PRE_TEST',
    });
    expect(occasionStatus({ ...base, role: 'PRE', gate: g })).toMatchObject({
      state: 'not_applicable',
      reasonCode: 'OPENED_BY_STAFF',
    });
  });

  it('is locked when no gate is configured', () => {
    expect(occasionStatus({ ...base, role: 'POST_IMMEDIATE' })).toMatchObject({
      reasonCode: 'NOT_CONFIGURED',
    });
  });
});

describe('R_DELAYED and T_NEAR (window after the post-test)', () => {
  const post = (daysAgo: number) => ({
    status: 'SUBMITTED' as const,
    submittedAt: new Date(now.getTime() - daysAgo * DAY),
  });

  it('waits for the post-test', () => {
    expect(occasionStatus({ ...base, role: 'R_DELAYED' })).toMatchObject({
      state: 'locked',
      reasonCode: 'AFTER_POST_TEST',
    });
    expect(
      occasionStatus({
        ...base,
        role: 'R_DELAYED',
        postAttempt: { status: 'IN_PROGRESS', submittedAt: null },
      }).state,
    ).toBe('locked');
  });

  it('opens on day 7 and closes at day 14', () => {
    expect(occasionStatus({ ...base, role: 'R_DELAYED', postAttempt: post(6.99) })).toMatchObject({
      state: 'not_yet_open',
      reasonCode: 'WINDOW_NOT_OPEN',
    });
    const open = occasionStatus({ ...base, role: 'T_NEAR', postAttempt: post(7) });
    expect(open.state).toBe('available');
    expect(new Date(open.closesAt!).getTime() - new Date(open.opensAt!).getTime()).toBe(7 * DAY);
    expect(occasionStatus({ ...base, role: 'R_DELAYED', postAttempt: post(13.99) }).state).toBe(
      'available',
    );
    expect(occasionStatus({ ...base, role: 'R_DELAYED', postAttempt: post(14) })).toMatchObject({
      state: 'closed',
      reasonCode: 'WINDOW_CLOSED',
    });
  });

  it('lets an attempt started in the window be finished after it closes', () => {
    expect(
      occasionStatus({
        ...base,
        role: 'R_DELAYED',
        postAttempt: post(20),
        attempt: { status: 'IN_PROGRESS', submittedAt: null },
      }).state,
    ).toBe('in_progress');
  });
});

it('lists T_NEAR only when it is on', () => {
  expect(studyRoles(cfg)).toEqual(['PRE', 'POST_IMMEDIATE', 'R_DELAYED', 'T_NEAR']);
  expect(studyRoles({ ...cfg, tNear: { ...cfg.tNear, enabled: false } })).not.toContain('T_NEAR');
});
