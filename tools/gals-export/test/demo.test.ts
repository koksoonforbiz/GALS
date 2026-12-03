import { describe, expect, it } from 'vitest';
import { demoUserIds, withoutDemoSessions } from '../src/demo';

describe('collab demo accounts are left out of exports', () => {
  it('drops sessions of demo users and keeps the rest in order', () => {
    const r = withoutDemoSessions(
      [
        { id: 's1', userId: 'real' },
        { id: 's2', userId: 'demo' },
        { id: 's3', userId: 'real2' },
      ],
      new Set(['demo']),
    );
    expect(r).toEqual({ kept: ['s1', 's3'], skipped: 1 });
  });

  it('no demo table (older database): nothing is excluded', async () => {
    const prisma = {
      $queryRawUnsafe: async () => {
        throw new Error('relation "collab_demo_account" does not exist');
      },
    };
    expect((await demoUserIds(prisma)).size).toBe(0);
  });

  it('reads demo user ids from collab_demo_account', async () => {
    const prisma = { $queryRawUnsafe: async () => [{ user_id: 'u1' }, { user_id: 'u2' }] };
    expect([...(await demoUserIds(prisma))]).toEqual(['u1', 'u2']);
  });
});
