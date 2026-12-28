import { rateLimit } from 'express-rate-limit';
import { getEnv } from '../config/env.js';

function createLimiter(windowMs: number, max: number, code: string, message: string) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => getEnv().NODE_ENV === 'test',
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code,
          message,
          requestId: String(res.getHeader('X-Request-Id') ?? 'unknown'),
        },
      });
    },
  });
}

export const authLoginLimiter = createLimiter(
  15 * 60 * 1000,
  15,
  'RATE_LIMITED',
  'Too many login attempts. Please try again later.',
);

export const authRegisterLimiter = createLimiter(
  60 * 60 * 1000,
  10,
  'RATE_LIMITED',
  'Too many registration attempts. Please try again later.',
);

export const authSensitiveLimiter = createLimiter(
  15 * 60 * 1000,
  5,
  'RATE_LIMITED',
  'Too many password reset or verification requests. Please try again later.',
);
