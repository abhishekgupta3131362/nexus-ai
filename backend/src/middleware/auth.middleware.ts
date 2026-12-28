import type { NextFunction, Request, Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { AppError } from './errors.js';
import type { SessionService } from '../services/session.service.js';
import type { TokenService } from '../services/token.service.js';

function extractBearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) {
    return null;
  }
  return parts[1].trim();
}

export function createAuthMiddleware(
  prisma: PrismaClient,
  tokenService: TokenService,
  sessionService: SessionService,
) {
  async function attachAuthContext(token: string, req: Request): Promise<void> {
    const payload = tokenService.verifyAccessToken(token);
    const active = await sessionService.isSessionActive(payload.sid, payload.sub);
    if (!active) {
      throw new AppError(401, 'SESSION_REVOKED', 'Session is revoked or expired');
    }

    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.isActive) {
      throw new AppError(401, 'ACCOUNT_UNAVAILABLE', 'Authenticated user is unavailable');
    }

    req.auth = {
      userId: user.id,
      sessionId: payload.sid,
      email: user.email,
      name: user.name,
      permissions: [],
    };
  }

  async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }
      await attachAuthContext(token, req);
      next();
    } catch (err) {
      next(err);
    }
  }

  async function optionalAuthenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const token = extractBearerToken(req);
      if (token) {
        await attachAuthContext(token, req);
      }
      next();
    } catch {
      // Optional auth ignores invalid/missing credentials and proceeds unauthenticated.
      next();
    }
  }

  return { authenticate, optionalAuthenticate };
}
