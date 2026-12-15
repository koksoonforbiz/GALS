import { Controller, Post, Get, Body, UseGuards, Request, UsePipes } from '@nestjs/common';
import { Throttle, SkipThrottle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ZodValidationPipe, PublicDoor, PrivateDoor } from '../common';
import { mustChangePassword } from './password-lifecycle.util';
import { MfaPolicyService } from './mfa-policy.service';
import {
  CreateUserSchema,
  LoginSchema,
  TwoFactorVerifySchema,
  TwoFactorResendSchema,
  TwoFactorDisableSchema,
  TotpSetupConfirmSchema,
  ChangePasswordSchema,
} from '@ats/shared';
import type {
  CreateUser,
  Login,
  UserRole,
  TwoFactorMethod,
  TwoFactorVerify,
  TwoFactorResend,
  TwoFactorDisable,
  TotpSetupConfirm,
  ChangePassword,
} from '@ats/shared';

interface RequestUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  twoFactorMethod: TwoFactorMethod | null;
  createdAt: Date;
  updatedAt: Date;
  isTemporaryPassword: boolean;
  passwordChangedAt: Date | null;
}

// ThrottlerGuard is now bound globally (APP_GUARD in app.module.ts) —
// no per-controller @UseGuards needed here anymore.
// Two-door: sign-in, 2FA and self-service password routes are served on both doors — see docs/two-door/api-classification.md.
@PublicDoor()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly mfaPolicy: MfaPolicyService,
  ) {}

  @Post('register')
  // Two-door: self-registration is a staff workflow — students are
  // provisioned by a teacher — so it is not served on the public door.
  @PrivateDoor()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @UsePipes(new ZodValidationPipe(CreateUserSchema))
  async register(@Body() dto: CreateUser) {
    return this.authService.register(dto);
  }

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UsePipes(new ZodValidationPipe(LoginSchema))
  async login(@Body() dto: Login, @Request() req: any) {
    return this.authService.login(dto, {
      ip: req?.ip,
      userAgent: req?.headers?.['user-agent'],
    });
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  async logout(
    @Body() body: { sessionId?: string } | undefined,
    @Request() req: { user: RequestUser & { sid?: string } },
  ) {
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined;
    await this.authService.logout(req.user.id, req.user.sid, sessionId);
    return { signedOut: true };
  }

  @Post('2fa/verify')
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  @UsePipes(new ZodValidationPipe(TwoFactorVerifySchema))
  async verifyTwoFactor(@Body() dto: TwoFactorVerify, @Request() req: any) {
    return this.authService.verifyTwoFactor(dto, {
      ip: req?.ip,
      userAgent: req?.headers?.['user-agent'],
    });
  }

  @Post('2fa/resend')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @UsePipes(new ZodValidationPipe(TwoFactorResendSchema))
  async resendTwoFactor(@Body() dto: TwoFactorResend) {
    await this.authService.resendTwoFactorCode(dto.challengeId);
    return { sent: true };
  }

  @Post('2fa/enable')
  @UseGuards(JwtAuthGuard)
  async enableTwoFactor(@Request() req: { user: RequestUser }) {
    return this.authService.enableTwoFactor(req.user.id);
  }

  @Post('2fa/enable/confirm')
  @UseGuards(JwtAuthGuard)
  @UsePipes(new ZodValidationPipe(TwoFactorVerifySchema))
  async confirmEnableTwoFactor(
    @Body() dto: TwoFactorVerify,
    @Request() req: { user: RequestUser },
  ) {
    return this.authService.confirmEnableTwoFactor(req.user.id, dto);
  }

  @Post('2fa/disable')
  @UseGuards(JwtAuthGuard)
  @UsePipes(new ZodValidationPipe(TwoFactorDisableSchema))
  async disableTwoFactor(@Body() dto: TwoFactorDisable, @Request() req: { user: RequestUser }) {
    return this.authService.disableTwoFactor(req.user.id, dto.password);
  }

  @Post('2fa/totp/setup')
  @UseGuards(JwtAuthGuard)
  async startTotpSetup(@Request() req: { user: RequestUser }) {
    return this.authService.startTotpSetup(req.user.id);
  }

  @Post('2fa/totp/setup/confirm')
  @UseGuards(JwtAuthGuard)
  @UsePipes(new ZodValidationPipe(TotpSetupConfirmSchema))
  async confirmTotpSetup(@Body() dto: TotpSetupConfirm, @Request() req: { user: RequestUser }) {
    return this.authService.confirmTotpSetup(req.user.id, dto.code);
  }

  // Checklist item 5 — self-service change, for an already-authenticated
  // user who still knows their current password. Deliberately no email
  // involved (product decision: no forgot-password/reset-link flow). A
  // fully-locked-out user's only recovery remains the teacher/admin
  // reset at `POST /user-management/users/:userId/reset-password`.
  // Not behind RolesGuard (only JwtAuthGuard), so it stays reachable
  // even while RolesGuard is blocking every other route for this user
  // with PASSWORD_CHANGE_REQUIRED.
  @Post('change-password')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  @UsePipes(new ZodValidationPipe(ChangePasswordSchema))
  async changePassword(
    @Body() dto: ChangePassword,
    @Request() req: { user: RequestUser & { sid?: string } },
  ) {
    await this.authService.changePassword(
      req.user.id,
      dto.currentPassword,
      dto.newPassword,
      req.user.sid,
    );
    return { changed: true };
  }

  @Get('me')
  @SkipThrottle()
  @UseGuards(JwtAuthGuard)
  async getMe(@Request() req: { user: RequestUser & { sid?: string } }) {
    const {
      isTemporaryPassword: _isTemporaryPassword,
      passwordChangedAt: _passwordChangedAt,
      sid: _sid,
      ...safe
    } = req.user;
    return {
      ...safe,
      mustChangePassword: mustChangePassword(req.user),
      mustEnrolMfa: this.mfaPolicy.mustEnrol(req.user),
    };
  }
}
