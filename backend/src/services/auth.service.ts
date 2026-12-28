import type { PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env.js';
import { AppError } from '../middleware/errors.js';
import type { OrganizationSummary, RequestMeta, SafeUser } from '../types/auth.js';
import { createOrgSlug, hashPassword, hashToken, normalizeEmail, verifyPassword } from '../utils/crypto.js';
import type { AuditService } from './audit.service.js';
import type { EmailService } from './email.service.js';
import type { SessionService } from './session.service.js';
import type { TokenService } from './token.service.js';
import { toSafeUser, type UserService } from './user.service.js';

export interface AuthTokensResult {
  accessToken: string;
  accessTokenExpiresIn: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  sessionId: string;
  user: SafeUser;
  organizations: OrganizationSummary[];
}

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly tokenService: TokenService,
    private readonly sessionService: SessionService,
    private readonly userService: UserService,
    private readonly emailService: EmailService,
    private readonly auditService: AuditService,
  ) {}

  async register(
    input: { name: string; email: string; password: string; organizationName?: string },
    meta: RequestMeta,
  ): Promise<{ user: SafeUser; organization: { id: string; name: string; slug: string }; message: string }> {
    const email = normalizeEmail(input.email);
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
    }

    const passwordHash = await hashPassword(input.password);
    const verificationPair = this.tokenService.generateEmailVerificationToken();
    const orgName = input.organizationName ?? `${input.name}'s Workspace`;

    const created = await this.prisma.$transaction(async (tx) => {
      const ownerRole = await tx.role.findUnique({ where: { name: 'ORGANIZATION_OWNER' } });
      if (!ownerRole) {
        throw new AppError(500, 'ROLE_CONFIG_MISSING', 'ORGANIZATION_OWNER role is not configured');
      }

      const user = await tx.user.create({
        data: {
          name: input.name,
          email,
          passwordHash,
          isEmailVerified: false,
          isActive: true,
        },
      });

      const organization = await tx.organization.create({
        data: {
          name: orgName,
          slug: createOrgSlug(orgName),
        },
      });

      await tx.organizationMember.create({
        data: {
          userId: user.id,
          organizationId: organization.id,
          roleId: ownerRole.id,
        },
      });

      await tx.emailVerificationToken.create({
        data: {
          userId: user.id,
          tokenHash: verificationPair.tokenHash,
          expiresAt: verificationPair.expiresAt,
        },
      });

      await this.auditService.log(
        {
          userId: user.id,
          organizationId: organization.id,
          action: 'auth.register',
          resource: `user:${user.id}`,
          meta,
        },
        tx,
      );

      return { user, organization };
    });

    // Send raw verification token via email abstraction ONLY (never stored raw or returned in API).
    await this.emailService.sendEmailVerification(
      created.user.email,
      created.user.name,
      verificationPair.rawToken,
    );

    return {
      user: toSafeUser(created.user),
      organization: {
        id: created.organization.id,
        name: created.organization.name,
        slug: created.organization.slug,
      },
      message: 'Registration successful. Please verify your email address before signing in.',
    };
  }

  async login(input: { email: string; password: string }, meta: RequestMeta): Promise<AuthTokensResult> {
    const env = getEnv();
    const email = normalizeEmail(input.email);
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user) {
      await this.auditService.log({
        action: 'auth.login_failed',
        resource: 'auth:login',
        meta,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const passwordValid = await verifyPassword(input.password, user.passwordHash);
    if (!passwordValid) {
      await this.auditService.log({
        userId: user.id,
        action: 'auth.login_failed',
        resource: `user:${user.id}`,
        meta,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    if (!user.isActive) {
      await this.auditService.log({
        userId: user.id,
        action: 'auth.login_disabled',
        resource: `user:${user.id}`,
        meta,
      });
      throw new AppError(403, 'ACCOUNT_DISABLED', 'Your account has been disabled');
    }

    if (env.REQUIRE_EMAIL_VERIFICATION && !user.isEmailVerified) {
      await this.auditService.log({
        userId: user.id,
        action: 'auth.login_unverified',
        resource: `user:${user.id}`,
        meta,
      });
      throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Please verify your email address before signing in');
    }

    const session = await this.sessionService.createSession(user.id, meta);
    const access = this.tokenService.signAccessToken(user.id, session.sessionId);
    const organizations = await this.userService.getUserOrganizations(user.id);

    await this.auditService.log({
      userId: user.id,
      organizationId: organizations[0]?.id ?? null,
      action: 'auth.login_succeeded',
      resource: `session:${session.sessionId}`,
      meta,
    });

    return {
      accessToken: access.token,
      accessTokenExpiresIn: access.expiresIn,
      refreshToken: session.rawRefreshToken,
      refreshTokenExpiresAt: session.expiresAt,
      sessionId: session.sessionId,
      user: toSafeUser(user),
      organizations,
    };
  }

  async refresh(rawRefreshToken: string, meta: RequestMeta): Promise<AuthTokensResult> {
    if (!rawRefreshToken) {
      throw new AppError(401, 'MISSING_REFRESH_TOKEN', 'Refresh token is required');
    }

    let rotated;
    try {
      rotated = await this.sessionService.rotateRefreshToken(rawRefreshToken, meta);
    } catch (err) {
      if (err instanceof AppError && err.code === 'REFRESH_TOKEN_REUSED') {
        await this.auditService.log({
          action: 'auth.refresh_token_reused',
          resource: 'auth:refresh',
          meta,
        });
      }
      throw err;
    }

    const user = await this.prisma.user.findUnique({ where: { id: rotated.userId } });
    if (!user || !user.isActive) {
      await this.sessionService.revokeAllUserSessions(rotated.userId);
      throw new AppError(401, 'ACCOUNT_UNAVAILABLE', 'Account is no longer active');
    }

    const access = this.tokenService.signAccessToken(user.id, rotated.sessionId);
    const organizations = await this.userService.getUserOrganizations(user.id);

    await this.auditService.log({
      userId: user.id,
      action: 'auth.token_refreshed',
      resource: `session:${rotated.sessionId}`,
      meta,
    });

    return {
      accessToken: access.token,
      accessTokenExpiresIn: access.expiresIn,
      refreshToken: rotated.rawRefreshToken,
      refreshTokenExpiresAt: rotated.expiresAt,
      sessionId: rotated.sessionId,
      user: toSafeUser(user),
      organizations,
    };
  }

  async logout(rawRefreshToken: string | undefined, currentUserId: string | undefined, currentSessionId: string | undefined, meta: RequestMeta): Promise<void> {
    let userId = currentUserId;
    let sessionId = currentSessionId;

    if (rawRefreshToken) {
      const revoked = await this.sessionService.revokeByRawToken(rawRefreshToken);
      if (revoked) {
        userId = revoked.userId;
        sessionId = revoked.sessionId;
      }
    } else if (currentUserId && currentSessionId) {
      await this.sessionService.revokeSessionById(currentSessionId, currentUserId);
    }

    await this.auditService.log({
      userId: userId ?? null,
      action: 'auth.logout',
      resource: sessionId ? `session:${sessionId}` : 'auth:logout',
      meta,
    });
  }

  async logoutAll(userId: string, meta: RequestMeta): Promise<{ revokedSessions: number }> {
    const count = await this.sessionService.revokeAllUserSessions(userId);
    await this.auditService.log({
      userId,
      action: 'auth.logout_all',
      resource: `user:${userId}`,
      meta,
    });
    return { revokedSessions: count };
  }

  async verifyEmail(rawToken: string, meta: RequestMeta): Promise<{ message: string }> {
    const tokenHash = hashToken(rawToken);
    const result = await this.prisma.$transaction(async (tx) => {
      const record = await tx.emailVerificationToken.findUnique({ where: { tokenHash } });
      if (!record || record.usedAt !== null) {
        throw new AppError(400, 'INVALID_VERIFICATION_TOKEN', 'Verification token is invalid or already used');
      }
      if (record.expiresAt.getTime() <= Date.now()) {
        throw new AppError(400, 'VERIFICATION_TOKEN_EXPIRED', 'Verification token has expired');
      }

      const marked = await tx.emailVerificationToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (marked.count !== 1) {
        throw new AppError(400, 'INVALID_VERIFICATION_TOKEN', 'Verification token has already been used');
      }

      await tx.user.update({
        where: { id: record.userId },
        data: { isEmailVerified: true },
      });

      await this.auditService.log(
        {
          userId: record.userId,
          action: 'auth.email_verified',
          resource: `user:${record.userId}`,
          meta,
        },
        tx,
      );

      return true;
    });

    void result;
    return { message: 'Email address verified successfully. You may now sign in.' };
  }

  async resendVerification(rawEmail: string, meta: RequestMeta): Promise<{ message: string }> {
    const email = normalizeEmail(rawEmail);
    const genericMessage = 'If an unverified account exists for that email, a verification link has been sent.';
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user || user.isEmailVerified || !user.isActive) {
      return { message: genericMessage };
    }

    const pair = this.tokenService.generateEmailVerificationToken();
    await this.prisma.$transaction(async (tx) => {
      await tx.emailVerificationToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.emailVerificationToken.create({
        data: {
          userId: user.id,
          tokenHash: pair.tokenHash,
          expiresAt: pair.expiresAt,
        },
      });
      await this.auditService.log(
        {
          userId: user.id,
          action: 'auth.verification_resent',
          resource: `user:${user.id}`,
          meta,
        },
        tx,
      );
    });

    await this.emailService.sendEmailVerification(user.email, user.name, pair.rawToken);
    return { message: genericMessage };
  }

  async forgotPassword(rawEmail: string, meta: RequestMeta): Promise<{ message: string }> {
    const email = normalizeEmail(rawEmail);
    const genericMessage = 'If an account exists for that email, a password reset link has been sent.';
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user || !user.isActive) {
      return { message: genericMessage };
    }

    const pair = this.tokenService.generatePasswordResetToken();
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: pair.tokenHash,
          expiresAt: pair.expiresAt,
        },
      });
      await this.auditService.log(
        {
          userId: user.id,
          action: 'auth.password_reset_requested',
          resource: `user:${user.id}`,
          meta,
        },
        tx,
      );
    });

    await this.emailService.sendPasswordReset(user.email, user.name, pair.rawToken);
    return { message: genericMessage };
  }

  async resetPassword(rawToken: string, newPassword: string, meta: RequestMeta): Promise<{ message: string }> {
    const tokenHash = hashToken(rawToken);
    const passwordHash = await hashPassword(newPassword);

    await this.prisma.$transaction(async (tx) => {
      const record = await tx.passwordResetToken.findUnique({ where: { tokenHash } });
      if (!record || record.usedAt !== null) {
        throw new AppError(400, 'INVALID_RESET_TOKEN', 'Password reset token is invalid or already used');
      }
      if (record.expiresAt.getTime() <= Date.now()) {
        throw new AppError(400, 'RESET_TOKEN_EXPIRED', 'Password reset token has expired');
      }

      const marked = await tx.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (marked.count !== 1) {
        throw new AppError(400, 'INVALID_RESET_TOKEN', 'Password reset token has already been used');
      }

      await tx.user.update({
        where: { id: record.userId },
        data: { passwordHash },
      });

      // Security requirement: invalidate ALL existing sessions after password reset.
      await this.sessionService.revokeAllUserSessions(record.userId, tx);

      await this.auditService.log(
        {
          userId: record.userId,
          action: 'auth.password_reset_completed',
          resource: `user:${record.userId}`,
          meta,
        },
        tx,
      );
    });

    return { message: 'Password has been reset successfully. Please sign in with your new password.' };
  }
}
