import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma';
import { SecurityEventService } from './security-event.service';

/** Must match signOptions.expiresIn in auth.module.ts. */
export const TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;

export type SessionEndReason =
  | 'signed_out'
  | 'replaced'
  | 'password_reset'
  | 'password_changed'
  | 'deactivated'
  | 'mfa_reset';

/** Machine-readable 401 codes the web client turns into a sign-in notice. */
export const SESSION_REPLACED = 'SESSION_REPLACED';
export const SESSION_ENDED = 'SESSION_ENDED';

/**
 * Server-side sign-in sessions (pen-test hardening, 15 December 2026).
 *
 * Before this, a sign-in token was a bare 24 h JWT: signing out only
 * deleted it from the browser, so a copied token kept working until it
 * expired. Now every sign-in opens an `auth_session` row and the token
 * carries its id as `sid`; JwtStrategy and WsAuthService refuse a token
 * whose row is ended. Ending happens on sign-out, on a staff password or
 * 2FA reset, on deactivation, on a self-service password change (other
 * sessions only), and, for roles in AUTH_SINGLE_SESSION_ROLES (default:
 * student), when the same account signs in again elsewhere.
 *
 * Tokens issued before this shipped carry no `sid`. They are accepted
 * until they expire (at most 24 h after the deploy) so nobody is thrown
 * out of a lesson by the deploy itself.
 */
@Injectable()
export class AuthSessionService {
  private readonly logger = new Logger(AuthSessionService.name);
  private readonly singleSessionRoles: Set<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly securityEvents: SecurityEventService,
    config: ConfigService,
  ) {
    const raw = config.get<string>('AUTH_SINGLE_SESSION_ROLES');
    this.singleSessionRoles = new Set(
      (raw ?? 'student')
        .split(',')
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  /** Opens a session for a successful sign-in and returns its id (the token's `sid`). */
  async open(
    user: { id: string; role: string },
    meta?: { ip?: string; userAgent?: string },
  ): Promise<string> {
    const now = new Date();
    if (this.singleSessionRoles.has(user.role)) {
      const ended = await this.prisma.authSession.updateMany({
        where: { userId: user.id, endedAt: null, expiresAt: { gt: now } },
        data: { endedAt: now, endedReason: 'replaced' },
      });
      if (ended.count > 0) {
        this.logger.log(`Sign-in ended ${ended.count} other session(s): userId=${user.id}`);
      }
    }
    const row = await this.prisma.authSession.create({
      data: {
        userId: user.id,
        expiresAt: new Date(now.getTime() + TOKEN_LIFETIME_MS),
        ipAddress: meta?.ip?.slice(0, 64),
        userAgent: meta?.userAgent?.slice(0, 512),
      },
      select: { id: true },
    });
    // Housekeeping, best effort: drop this user's rows that expired over a week ago.
    Promise.resolve(
      this.prisma.authSession.deleteMany({
        where: { userId: user.id, expiresAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } },
      }),
    ).catch(() => {});
    return row.id;
  }

  /**
   * Throws 401 unless the session is live. `sid` undefined means a token
   * issued before sessions existed: accepted (see the class comment).
   */
  async assertActive(sid: string | undefined, userId: string): Promise<void> {
    if (sid === undefined) return;
    const row = await this.prisma.authSession.findUnique({
      where: { id: sid },
      select: { userId: true, endedAt: true, endedReason: true },
    });
    if (row && row.userId === userId && !row.endedAt) return;

    this.securityEvents.record({
      type: 'REVOKED_TOKEN_REUSE',
      userId,
      metadata: { sid, reason: row?.endedReason ?? 'unknown_session' },
    });
    if (row?.endedReason === 'replaced') {
      throw new UnauthorizedException({
        message: 'You were signed out because your account signed in on another device.',
        code: SESSION_REPLACED,
      });
    }
    throw new UnauthorizedException({
      message: 'Your session has ended. Please sign in again.',
      code: SESSION_ENDED,
    });
  }

  /** Ends one session (sign-out). Only the owner's own session is touched. */
  async end(sid: string | undefined, userId: string, reason: SessionEndReason): Promise<void> {
    if (!sid) return;
    await this.prisma.authSession.updateMany({
      where: { id: sid, userId, endedAt: null },
      data: { endedAt: new Date(), endedReason: reason },
    });
  }

  /** Ends every live session of a user, optionally keeping one (the caller's own). */
  async endAllForUser(userId: string, reason: SessionEndReason, keepSid?: string): Promise<number> {
    const { count } = await this.prisma.authSession.updateMany({
      where: { userId, endedAt: null, ...(keepSid ? { id: { not: keepSid } } : {}) },
      data: { endedAt: new Date(), endedReason: reason },
    });
    if (count > 0) this.logger.log(`Ended ${count} session(s) (${reason}): userId=${userId}`);
    return count;
  }
}
