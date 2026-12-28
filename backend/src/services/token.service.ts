import jwt from 'jsonwebtoken';
import { getEnv } from '../config/env.js';
import { AppError } from '../middleware/errors.js';
import type { AccessTokenPayload } from '../types/auth.js';
import { generateSecureToken, hashToken } from '../utils/crypto.js';

export interface OpaqueTokenPair {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
}

export class TokenService {
  signAccessToken(userId: string, sessionId: string): { token: string; expiresIn: string } {
    const env = getEnv();
    const token = jwt.sign(
      {
        sub: userId,
        sid: sessionId,
      },
      env.JWT_SECRET,
      {
        algorithm: 'HS256',
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions['expiresIn'],
      },
    );
    return { token, expiresIn: env.JWT_ACCESS_EXPIRES_IN };
  }

  verifyAccessToken(token: string): AccessTokenPayload {
    const env = getEnv();
    try {
      const decoded = jwt.verify(token, env.JWT_SECRET, {
        algorithms: ['HS256'],
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      });

      if (typeof decoded !== 'object' || decoded === null) {
        throw new Error('Malformed token payload');
      }
      const payload = decoded as Partial<AccessTokenPayload>;
      if (!payload.sub || !payload.sid || !payload.iss || !payload.aud || !payload.iat || !payload.exp) {
        throw new Error('Missing required JWT claims');
      }
      return payload as AccessTokenPayload;
    } catch (err) {
      if (err instanceof jwt.TokenExpiredError) {
        throw new AppError(401, 'TOKEN_EXPIRED', 'Access token has expired');
      }
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid access token');
    }
  }

  generateRefreshToken(): OpaqueTokenPair {
    const env = getEnv();
    const rawToken = generateSecureToken(48);
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
    return { rawToken, tokenHash: hashToken(rawToken), expiresAt };
  }

  generateEmailVerificationToken(): OpaqueTokenPair {
    const env = getEnv();
    const rawToken = generateSecureToken(32);
    const expiresAt = new Date(Date.now() + env.EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000);
    return { rawToken, tokenHash: hashToken(rawToken), expiresAt };
  }

  generatePasswordResetToken(): OpaqueTokenPair {
    const env = getEnv();
    const rawToken = generateSecureToken(32);
    const expiresAt = new Date(Date.now() + env.PASSWORD_RESET_TTL_MINUTES * 60 * 1000);
    return { rawToken, tokenHash: hashToken(rawToken), expiresAt };
  }
}
