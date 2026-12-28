import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getEnv } from '../config/env.js';
import { AppError } from './errors.js';
import { timingSafeEqualHex } from '../utils/crypto.js';

export const CSRF_COOKIE_NAME = 'nexus_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';
export const REFRESH_COOKIE_NAME = 'nexus_refresh';

export function issueCsrfCookie(res: Response): string {
  const env = getEnv();
  const token = crypto.randomBytes(24).toString('hex');
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false, // Must be readable by SPA to mirror in X-CSRF-Token header
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/',
    maxAge: 24 * 60 * 60 * 1000,
  });
  return token;
}

/**
 * Double-submit cookie CSRF guard for cookie-authenticated state-changing endpoints
 * (refresh / logout). Skipped when CSRF_ENABLED=false (e.g. non-browser API tests)
 * or when client uses Authorization Bearer without relying on cookies.
 */
export function verifyCsrf(req: Request, _res: Response, next: NextFunction): void {
  const env = getEnv();
  if (!env.CSRF_ENABLED) {
    return next();
  }

  const hasRefreshCookie = Boolean(req.cookies?.[REFRESH_COOKIE_NAME]);
  if (!hasRefreshCookie) {
    return next();
  }

  const cookieToken = String(req.cookies?.[CSRF_COOKIE_NAME] ?? '');
  const headerToken = String(req.header(CSRF_HEADER_NAME) ?? '');

  if (!cookieToken || !headerToken || !timingSafeEqualHex(cookieToken, headerToken)) {
    return next(new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token'));
  }

  next();
}
