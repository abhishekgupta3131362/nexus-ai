import crypto from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../middleware/errors.js';
import type { RequestMeta } from '../types/auth.js';
import { hashToken } from '../utils/crypto.js';
import type { TokenService } from './token.service.js';

export interface CreatedSession {
  sessionId: string;
  familyId: string;
  rawRefreshToken: string;
  expiresAt: Date;
}

export interface RotatedSession extends CreatedSession {
  userId: string;
}

export class SessionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly tokenService: TokenService,
  ) {}

  async createSession(
    userId: string,
    meta: RequestMeta,
    tx?: Prisma.TransactionClient,
    familyId?: string,
  ): Promise<CreatedSession> {
    const db = tx ?? this.prisma;
    const pair = this.tokenService.generateRefreshToken();
    const resolvedFamilyId = familyId ?? crypto.randomUUID();

    const record = await db.refreshToken.create({
      data: {
        userId,
        familyId: resolvedFamilyId,
        tokenHash: pair.tokenHash,
        expiresAt: pair.expiresAt,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent ? meta.userAgent.slice(0, 512) : null,
      },
    });

    return {
      sessionId: record.id,
      familyId: resolvedFamilyId,
      rawRefreshToken: pair.rawToken,
      expiresAt: pair.expiresAt,
    };
  }

  /**
   * Atomically rotates a refresh token with token-family tracking and reuse detection.
   * Uses conditional updateMany (`revokedAt: null`) inside a transaction to prevent
   * concurrent double-rotation race conditions.
   */
  async rotateRefreshToken(rawRefreshToken: string, meta: RequestMeta): Promise<RotatedSession> {
    const tokenHash = hashToken(rawRefreshToken);

    const outcome = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (!existing) {
        return { kind: 'invalid' as const };
      }

      if (existing.revokedAt !== null) {
        // Token reuse detected! Revoke the ENTIRE token family to neutralize theft.
        await tx.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return { kind: 'reused' as const, userId: existing.userId, familyId: existing.familyId };
      }

      if (existing.expiresAt.getTime() <= Date.now()) {
        await tx.refreshToken.updateMany({
          where: { id: existing.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return { kind: 'expired' as const };
      }

      // Atomic compare-and-swap: only one concurrent caller can revoke an active token.
      const revoked = await tx.refreshToken.updateMany({
        where: { id: existing.id, revokedAt: null },
        data: { revokedAt: new Date(), lastUsedAt: new Date() },
      });

      if (revoked.count !== 1) {
        await tx.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return { kind: 'reused' as const, userId: existing.userId, familyId: existing.familyId };
      }

      const next = await this.createSession(existing.userId, meta, tx, existing.familyId);
      return { kind: 'ok' as const, userId: existing.userId, session: next };
    });

    if (outcome.kind === 'reused') {
      throw new AppError(
        401,
        'REFRESH_TOKEN_REUSED',
        'Refresh token reuse detected. All sessions in this token family have been revoked.',
      );
    }
    if (outcome.kind === 'expired') {
      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh token has expired');
    }
    if (outcome.kind === 'invalid') {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token');
    }

    return { userId: outcome.userId, ...outcome.session };
  }

  async isSessionActive(sessionId: string, userId: string): Promise<boolean> {
    const session = await this.prisma.refreshToken.findUnique({ where: { id: sessionId } });
    if (!session || session.userId !== userId) return false;
    if (session.revokedAt !== null) return false;
    return session.expiresAt.getTime() > Date.now();
  }

  async revokeByRawToken(rawRefreshToken: string): Promise<{ userId: string; sessionId: string } | null> {
    const tokenHash = hashToken(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!existing) return null;
    if (existing.revokedAt === null) {
      await this.prisma.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });
    }
    return { userId: existing.userId, sessionId: existing.id };
  }

  async revokeSessionById(sessionId: string, userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAllUserSessions(userId: string, tx?: Prisma.TransactionClient): Promise<number> {
    const db = tx ?? this.prisma;
    const result = await db.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  async listActiveSessions(userId: string) {
    return this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: {
        id: true,
        familyId: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }
}
