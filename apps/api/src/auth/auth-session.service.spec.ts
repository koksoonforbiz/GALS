import { UnauthorizedException } from '@nestjs/common';
import { AuthSessionService, SESSION_ENDED, SESSION_REPLACED } from './auth-session.service';

function make(roles?: string) {
  const prisma = {
    authSession: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(async () => ({ id: 'sid-new' })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      findUnique: jest.fn(),
    },
  };
  const securityEvents = { record: jest.fn() };
  const config = { get: jest.fn(() => roles) };
  const service = new AuthSessionService(prisma as any, securityEvents as any, config as any);
  return { service, prisma, securityEvents };
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    expect(err).toBeInstanceOf(UnauthorizedException);
    return ((err as UnauthorizedException).getResponse() as { code?: string }).code;
  }
}

describe('AuthSessionService.open', () => {
  it('ends the other live sessions of a student (one device at a time)', async () => {
    const { service, prisma } = make();
    const sid = await service.open({ id: 'u1', role: 'student' }, { ip: '1.2.3.4' });
    expect(sid).toBe('sid-new');
    expect(prisma.authSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', endedAt: null }),
        data: expect.objectContaining({ endedReason: 'replaced' }),
      }),
    );
    const created = (prisma.authSession.create.mock.calls[0] as any[])[0].data;
    expect(created.userId).toBe('u1');
    expect(created.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
  });

  it('leaves a teacher signed in on other devices by default', async () => {
    const { service, prisma } = make();
    await service.open({ id: 't1', role: 'teacher' });
    expect(prisma.authSession.updateMany).not.toHaveBeenCalled();
    expect(prisma.authSession.create).toHaveBeenCalled();
  });

  it('follows AUTH_SINGLE_SESSION_ROLES', async () => {
    const { service, prisma } = make('student, teacher');
    await service.open({ id: 't1', role: 'teacher' });
    expect(prisma.authSession.updateMany).toHaveBeenCalled();
  });
});

describe('AuthSessionService.assertActive', () => {
  it('accepts a token issued before sessions existed (no sid)', async () => {
    const { service, prisma } = make();
    await expect(service.assertActive(undefined, 'u1')).resolves.toBeUndefined();
    expect(prisma.authSession.findUnique).not.toHaveBeenCalled();
  });

  it('accepts a live session of the same user', async () => {
    const { service, prisma } = make();
    prisma.authSession.findUnique.mockResolvedValue({ userId: 'u1', endedAt: null });
    await expect(service.assertActive('s1', 'u1')).resolves.toBeUndefined();
  });

  it('refuses a session ended by a newer sign-in, with SESSION_REPLACED', async () => {
    const { service, prisma, securityEvents } = make();
    prisma.authSession.findUnique.mockResolvedValue({
      userId: 'u1',
      endedAt: new Date(),
      endedReason: 'replaced',
    });
    expect(await codeOf(service.assertActive('s1', 'u1'))).toBe(SESSION_REPLACED);
    expect(securityEvents.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'REVOKED_TOKEN_REUSE', userId: 'u1' }),
    );
  });

  it('refuses a signed-out session, with SESSION_ENDED', async () => {
    const { service, prisma } = make();
    prisma.authSession.findUnique.mockResolvedValue({
      userId: 'u1',
      endedAt: new Date(),
      endedReason: 'signed_out',
    });
    expect(await codeOf(service.assertActive('s1', 'u1'))).toBe(SESSION_ENDED);
  });

  it("refuses another user's session id and an unknown one", async () => {
    const { service, prisma } = make();
    prisma.authSession.findUnique.mockResolvedValue({ userId: 'other', endedAt: null });
    expect(await codeOf(service.assertActive('s1', 'u1'))).toBe(SESSION_ENDED);
    prisma.authSession.findUnique.mockResolvedValue(null);
    expect(await codeOf(service.assertActive('s2', 'u1'))).toBe(SESSION_ENDED);
  });
});

describe('AuthSessionService.end / endAllForUser', () => {
  it("ends only the caller's own session on sign-out", async () => {
    const { service, prisma } = make();
    await service.end('s1', 'u1', 'signed_out');
    expect(prisma.authSession.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', userId: 'u1', endedAt: null },
      data: expect.objectContaining({ endedReason: 'signed_out' }),
    });
  });

  it('keeps the current session on a self-service password change', async () => {
    const { service, prisma } = make();
    await service.endAllForUser('u1', 'password_changed', 's-keep');
    expect(prisma.authSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', endedAt: null, id: { not: 's-keep' } },
      data: expect.objectContaining({ endedReason: 'password_changed' }),
    });
  });
});
