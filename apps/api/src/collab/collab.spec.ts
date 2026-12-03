/**
 * Collaborative project course: switch, course check and guards
 * (docs/collab/INTEGRATION_POINTS.md, I1). Unit tests, no database.
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { MODULE_METADATA } from '@nestjs/common/constants';
import {
  COLLAB_COURSE_CACHE_TTL_MS,
  CollabConfigService,
  collabEnabled,
} from './collab-config.service';
import { CollabAccessGuard, CollabEnabledGuard } from './collab.guards';
import { CollabModule } from './collab.module';

const COURSE = '11111111-1111-4111-8111-111111111111';

function withSwitch(value: string | undefined, fn: () => unknown) {
  const before = process.env.COLLAB_ENABLED;
  if (value === undefined) delete process.env.COLLAB_ENABLED;
  else process.env.COLLAB_ENABLED = value;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.COLLAB_ENABLED;
    else process.env.COLLAB_ENABLED = before;
  }
}

function prismaMock(opts: {
  config?: { enabled: boolean } | null;
  teacherId?: string;
  enrolment?: 'ACTIVE' | 'DROPPED' | null;
}) {
  return {
    collabCourseConfig: { findUnique: jest.fn().mockResolvedValue(opts.config ?? null) },
    course: { findUnique: jest.fn().mockResolvedValue({ teacherId: opts.teacherId ?? 't-owner' }) },
    enrollment: {
      findUnique: jest.fn().mockResolvedValue(opts.enrolment ? { status: opts.enrolment } : null),
    },
  };
}

function ctx(
  user: { id: string; role: string } | undefined,
  courseId: string | undefined = COURSE,
) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user, params: { courseId } }) }),
  } as never;
}

describe('collab switch', () => {
  it('is off unless COLLAB_ENABLED is exactly "true"', () => {
    expect(collabEnabled({})).toBe(false);
    expect(collabEnabled({ COLLAB_ENABLED: 'false' })).toBe(false);
    expect(collabEnabled({ COLLAB_ENABLED: '1' })).toBe(false);
    expect(collabEnabled({ COLLAB_ENABLED: 'TRUE' })).toBe(false);
    expect(collabEnabled({ COLLAB_ENABLED: 'true' })).toBe(true);
  });

  it('CollabEnabledGuard: 404 when off, passes when on', () => {
    const g = new CollabEnabledGuard();
    withSwitch(undefined, () => expect(() => g.canActivate()).toThrow(NotFoundException));
    withSwitch('false', () => expect(() => g.canActivate()).toThrow(NotFoundException));
    withSwitch('true', () => expect(g.canActivate()).toBe(true));
  });
});

describe('CollabConfigService.isCollabCourse', () => {
  afterEach(() => delete process.env.COLLAB_ENABLED);

  it('switch off: false without touching the database', async () => {
    const prisma = prismaMock({ config: { enabled: true } });
    const svc = new CollabConfigService(prisma as never);
    expect(await svc.isCollabCourse(COURSE)).toBe(false);
    expect(prisma.collabCourseConfig.findUnique).not.toHaveBeenCalled();
  });

  it('switch on: false with no row or a disabled row, true with an enabled row', async () => {
    process.env.COLLAB_ENABLED = 'true';
    expect(
      await new CollabConfigService(prismaMock({ config: null }) as never).isCollabCourse(COURSE),
    ).toBe(false);
    expect(
      await new CollabConfigService(
        prismaMock({ config: { enabled: false } }) as never,
      ).isCollabCourse(COURSE),
    ).toBe(false);
    expect(
      await new CollabConfigService(
        prismaMock({ config: { enabled: true } }) as never,
      ).isCollabCourse(COURSE),
    ).toBe(true);
  });

  it('caches for the TTL, refreshes after it, and invalidate() forgets at once', async () => {
    process.env.COLLAB_ENABLED = 'true';
    const prisma = prismaMock({ config: { enabled: true } });
    const svc = new CollabConfigService(prisma as never);
    const t0 = 1_000_000;
    await svc.isCollabCourse(COURSE, t0);
    await svc.isCollabCourse(COURSE, t0 + COLLAB_COURSE_CACHE_TTL_MS - 1);
    expect(prisma.collabCourseConfig.findUnique).toHaveBeenCalledTimes(1);
    await svc.isCollabCourse(COURSE, t0 + COLLAB_COURSE_CACHE_TTL_MS);
    expect(prisma.collabCourseConfig.findUnique).toHaveBeenCalledTimes(2);
    svc.invalidate(COURSE);
    await svc.isCollabCourse(COURSE, t0 + COLLAB_COURSE_CACHE_TTL_MS + 1);
    expect(prisma.collabCourseConfig.findUnique).toHaveBeenCalledTimes(3);
  });
});

describe('CollabAccessGuard', () => {
  beforeEach(() => (process.env.COLLAB_ENABLED = 'true'));
  afterEach(() => delete process.env.COLLAB_ENABLED);

  const guard = (opts: Parameters<typeof prismaMock>[0]) => {
    const prisma = prismaMock(opts);
    return new CollabAccessGuard(new CollabConfigService(prisma as never), prisma as never);
  };

  it('signed out: 403', async () => {
    await expect(guard({ config: { enabled: true } }).canActivate(ctx(undefined))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('course that is not collab (or switch off): 404 for everyone', async () => {
    await expect(
      guard({ config: null }).canActivate(ctx({ id: 'a', role: 'admin' })),
    ).rejects.toThrow(NotFoundException);
    delete process.env.COLLAB_ENABLED;
    await expect(
      guard({ config: { enabled: true } }).canActivate(ctx({ id: 'a', role: 'admin' })),
    ).rejects.toThrow(NotFoundException);
  });

  it('students: ACTIVE enrolment only', async () => {
    const s = { id: 's1', role: 'student' };
    expect(
      await guard({ config: { enabled: true }, enrolment: 'ACTIVE' }).canActivate(ctx(s)),
    ).toBe(true);
    await expect(
      guard({ config: { enabled: true }, enrolment: 'DROPPED' }).canActivate(ctx(s)),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      guard({ config: { enabled: true }, enrolment: null }).canActivate(ctx(s)),
    ).rejects.toThrow(ForbiddenException);
  });

  it('teachers: own course only; admins: any', async () => {
    expect(
      await guard({ config: { enabled: true }, teacherId: 't1' }).canActivate(
        ctx({ id: 't1', role: 'teacher' }),
      ),
    ).toBe(true);
    await expect(
      guard({ config: { enabled: true }, teacherId: 't1' }).canActivate(
        ctx({ id: 't2', role: 'teacher' }),
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(
      await guard({ config: { enabled: true } }).canActivate(ctx({ id: 'a', role: 'admin' })),
    ).toBe(true);
  });
});

describe('CollabModule isolation (I1)', () => {
  it('registers no global guard, interceptor, filter or pipe', () => {
    const providers = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CollabModule) ??
      []) as Array<unknown>;
    const globals = [APP_GUARD, APP_INTERCEPTOR, APP_FILTER, APP_PIPE];
    for (const p of providers) {
      const token = typeof p === 'object' && p !== null ? (p as { provide?: unknown }).provide : p;
      expect(globals).not.toContain(token);
    }
  });

  it('imports only RagModule (for the malware scanner) and exports only collab services', () => {
    const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, CollabModule) ?? []) as Array<{
      name: string;
    }>;
    expect(imports.map((m) => m.name)).toEqual(['RagModule']);
    const exported = (Reflect.getMetadata(MODULE_METADATA.EXPORTS, CollabModule) ?? []) as Array<{
      name: string;
    }>;
    expect(exported.map((e) => e.name).sort()).toEqual([
      'CollabConfigService',
      'CollabFlagsService',
    ]);
  });
});
