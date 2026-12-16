import {
  AI_LIMIT_MESSAGE,
  StudentAiBudgetService,
  StudentAiLimitException,
  rethrowStudentAiLimit,
} from './student-ai-budget.service';

interface AlertRow {
  id: string;
  userId: string;
  thresholdPct: number;
  limitSgd: number;
  resolvedAt: Date | null;
  resolution?: string;
  resolvedBy?: string;
}

/** Small in-memory stand-in for the tables the service touches. */
function setup(env: Record<string, string | undefined> = { LLM_STUDENT_LIMIT_SGD: '30' }) {
  const state = {
    usd: 0,
    limits: new Map<string, number>(),
    alerts: [] as AlertRow[],
    roles: { s1: 'student', s2: 'student', t1: 'teacher', a1: 'admin' } as Record<string, string>,
  };
  const matches = (a: AlertRow, w: any) =>
    (w.id === undefined || a.id === w.id) &&
    (w.userId === undefined || a.userId === w.userId) &&
    (w.limitSgd === undefined || a.limitSgd === w.limitSgd) &&
    (w.resolvedAt !== null || a.resolvedAt === null) &&
    (w.thresholdPct?.lt === undefined || a.thresholdPct < w.thresholdPct.lt);
  const prisma: any = {
    user: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.roles[where.id]
          ? { role: state.roles[where.id], name: where.id, loginId: null }
          : null,
      ),
      // s1 is in a course of t1; s2 is not.
      findFirst: jest.fn(async ({ where }: any) =>
        where.enrollments && where.id !== 's1' ? null : { id: where.id },
      ),
    },
    llmUsageLog: { aggregate: jest.fn(async () => ({ _sum: { totalCost: state.usd } })) },
    llmStudentLimit: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.limits.has(where.userId) ? { limitSgd: state.limits.get(where.userId) } : null,
      ),
      upsert: jest.fn(async ({ where, create }: any) =>
        state.limits.set(where.userId, create.limitSgd),
      ),
    },
    llmStudentAlert: {
      findMany: jest.fn(async ({ where }: any) => state.alerts.filter((a) => matches(a, where))),
      findUnique: jest.fn(
        async ({ where }: any) => state.alerts.find((a) => a.id === where.id) ?? null,
      ),
      createMany: jest.fn(async ({ data }: any) => {
        const fresh = data.filter(
          (d: any) =>
            !state.alerts.some(
              (a) =>
                a.userId === d.userId &&
                a.thresholdPct === d.thresholdPct &&
                a.limitSgd === d.limitSgd,
            ),
        );
        for (const d of fresh)
          state.alerts.push({ id: `al${state.alerts.length}`, resolvedAt: null, ...d });
        return { count: fresh.length };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        for (const a of state.alerts) if (matches(a, where)) Object.assign(a, data);
      }),
    },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const securityEvents = { record: jest.fn() };
  const mailer = { sendStaffAlert: jest.fn(async () => undefined) };
  const service = new StudentAiBudgetService(
    prisma,
    { get: (k: string) => env[k] } as any,
    securityEvents as any,
    mailer as any,
  );
  /** Spend up to a total in SGD, at the default rate. */
  const spendTo = async (sgd: number) => {
    state.usd = sgd / 1.3;
    await service.afterSpend('s1', 0.01);
  };
  const open = () => state.alerts.filter((a) => !a.resolvedAt).map((a) => a.thresholdPct);
  return { service, state, prisma, securityEvents, mailer, spendTo, open };
}

describe('StudentAiBudgetService', () => {
  describe('refusing calls', () => {
    it('lets a student through below the allowance and refuses at it', async () => {
      const { service, state } = setup();
      state.usd = 29.9 / 1.3;
      await expect(service.assertWithin('s1', 'chatbot')).resolves.toBeUndefined();
      state.usd = 30.01 / 1.3;
      await expect(service.assertWithin('s1', 'chatbot')).rejects.toThrow(AI_LIMIT_MESSAGE);
    });

    it('answers 429 with a code the web app can recognise', () => {
      const e = new StudentAiLimitException();
      expect(e.getStatus()).toBe(429);
      expect(e.getResponse()).toMatchObject({ code: 'AI_LIMIT_REACHED' });
      expect(AI_LIMIT_MESSAGE).not.toContain('\u2014');
    });

    it('never refuses staff, calls without a student, or calls that finish a paid answer', async () => {
      const { service, state } = setup();
      state.usd = 1000;
      await service.assertWithin('t1', 'chatbot');
      await service.assertWithin(undefined, 'chatbot');
      await service.assertWithin('s1', 'prompt_classifier');
      await service.assertWithin('s1', 'faithfulness_check');
      await service.assertWithin('s1', 'dialogue_chat_retry');
      await expect(service.assertWithin('s1', 'dialogue_chat')).rejects.toThrow();
    });

    it('does nothing when no allowance is configured', async () => {
      const { service, state, spendTo } = setup({});
      await spendTo(1000);
      await service.assertWithin('s1', 'chatbot');
      expect(state.alerts).toHaveLength(0);
    });

    it("uses the student's own limit over the default, and leaves others alone", async () => {
      const { service, state } = setup();
      state.limits.set('s1', 50);
      state.usd = 40 / 1.3;
      await service.assertWithin('s1', 'chatbot');
      await expect(service.assertWithin('s2', 'chatbot')).rejects.toThrow();
    });

    it('does not count research calls about the student', async () => {
      const { service, prisma } = setup();
      await service.spentSgd('s1');
      expect(prisma.llmUsageLog.aggregate.mock.calls[0][0].where).toEqual({
        userId: 's1',
        feature: { notIn: ['prompt_classifier'] },
      });
    });
  });

  describe('alerts', () => {
    it('alerts once at 50, 75, 90, 95 and 100 percent, keeping one open alert', async () => {
      const { spendTo, open, state, securityEvents } = setup();
      await spendTo(14.9);
      expect(open()).toEqual([]);
      for (const [sgd, pct] of [
        [15.1, 50],
        [22.6, 75],
        [27.1, 90],
        [28.6, 95],
        [30.1, 100],
      ] as const) {
        await spendTo(sgd);
        await spendTo(sgd); // the next call does not repeat it
        expect(open()).toEqual([pct]);
      }
      expect(state.alerts).toHaveLength(5);
      expect(securityEvents.record).toHaveBeenCalledTimes(1);
    });

    it('opens only the highest when one call passes several', async () => {
      const { spendTo, open } = setup();
      await spendTo(28);
      expect(open()).toEqual([90]);
    });

    it('never throws when the check itself fails', async () => {
      const { service, prisma } = setup();
      prisma.llmUsageLog.aggregate.mockRejectedValueOnce(new Error('db down'));
      await expect(service.afterSpend('s1', 1)).resolves.toBeUndefined();
    });

    it('emails only when addresses are configured', async () => {
      const off = setup();
      await off.spendTo(16);
      expect(off.mailer.sendStaffAlert).not.toHaveBeenCalled();
      const on = setup({ LLM_STUDENT_LIMIT_SGD: '30', AI_ALERT_EMAILS: 'a@x.test, b@x.test' });
      await on.spendTo(16);
      expect(on.mailer.sendStaffAlert).toHaveBeenCalledWith(
        ['a@x.test', 'b@x.test'],
        expect.stringContaining('50%'),
        expect.stringContaining('S$16.00 of S$30.00'),
      );
    });
  });

  describe('staff decisions', () => {
    const admin = { id: 'a1', role: 'admin' };
    const teacher = { id: 't1', role: 'teacher' };

    it('raising the limit answers the alert, unblocks, and alerts again later', async () => {
      const { service, spendTo, open } = setup();
      await spendTo(30.5);
      await expect(service.assertWithin('s1', 'chatbot')).rejects.toThrow();
      await service.setLimit(admin, 's1', 60);
      expect(open()).toEqual([]);
      await service.assertWithin('s1', 'chatbot');
      await spendTo(31); // 51% of 60: already behind them
      expect(open()).toEqual([]);
      await spendTo(45.1);
      expect(open()).toEqual([75]);
    });

    it('keeping the limit closes the alert until the next percentage', async () => {
      const { service, spendTo, open, state } = setup();
      await spendTo(16);
      await service.keepLimit(teacher, state.alerts[0]!.id);
      await spendTo(17);
      expect(open()).toEqual([]);
      await spendTo(23);
      expect(open()).toEqual([75]);
    });

    it('refuses a teacher whose courses the student is not in, and bad amounts', async () => {
      const { service } = setup();
      await expect(service.setLimit(teacher, 's2', 40)).rejects.toThrow('your own courses');
      for (const bad of [0, -5, 1001, Number.NaN, '40', null])
        await expect(service.setLimit(admin, 's1', bad)).rejects.toThrow('between S$1 and S$1,000');
    });
  });

  it('rethrowStudentAiLimit passes on only the allowance error', () => {
    expect(() => rethrowStudentAiLimit(new Error('other'))).not.toThrow();
    expect(() => rethrowStudentAiLimit(new StudentAiLimitException())).toThrow(
      StudentAiLimitException,
    );
  });
});
