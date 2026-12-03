/**
 * Demo accounts of the collaborative project course (collab_demo_account) are
 * never research data: their sessions are left out of every export unless
 * --include-demo is given (docs/collab/INTEGRATION_POINTS.md, I10).
 * On a database without the table (older deployments) nothing is excluded.
 */
export interface RawQuerier {
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
}

export async function demoUserIds(prisma: RawQuerier): Promise<Set<string>> {
  try {
    const rows = (await prisma.$queryRawUnsafe(
      'SELECT user_id::text AS user_id FROM collab_demo_account',
    )) as Array<{ user_id: string }>;
    return new Set(rows.map((r) => r.user_id));
  } catch {
    return new Set();
  }
}

/** Drop sessions that belong to demo accounts; returns the kept ids in order. */
export function withoutDemoSessions(
  sessions: Array<{ id: string; userId: string }>,
  demo: Set<string>,
): { kept: string[]; skipped: number } {
  const kept = sessions.filter((s) => !demo.has(s.userId)).map((s) => s.id);
  return { kept, skipped: sessions.length - kept.length };
}
