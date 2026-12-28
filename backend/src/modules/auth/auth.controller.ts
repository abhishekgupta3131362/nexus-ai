import type { NextFunction, Request, Response } from 'express';
import { getEnv } from '../../config/env.js';
import {
  CSRF_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  issueCsrfCookie,
} from '../../middleware/csrf.middleware.js';
import { AppError } from '../../middleware/errors.js';
import type { AuthService } from '../../services/auth.service.js';
import type { RequestMeta } from '../../types/auth.js';
import {
  forgotPasswordSchema,
  loginSchema,
  refreshTokenBodySchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '../../validators/auth.validators.js';

function getMeta(req: Request): RequestMeta {
  return {
    ipAddress: req.ip ?? req.socket?.remoteAddress ?? null,
    userAgent: req.header('user-agent') ?? null,
  };
}

function setRefreshCookie(res: Response, rawToken: string, expiresAt: Date): void {
  const env = getEnv();
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/v1/auth',
    expires: expiresAt,
  });
}

function clearAuthCookies(res: Response): void {
  const env = getEnv();
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/v1/auth',
  });
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/',
  });
}

export class AuthController {
  constructor(private readonly authService: AuthService) {}

  register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid registration payload', parsed.error.flatten());
      }
      const result = await this.authService.register(parsed.data, getMeta(req));
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  };

  login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid login payload', parsed.error.flatten());
      }
      const result = await this.authService.login(parsed.data, getMeta(req));
      setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt);
      const csrfToken = issueCsrfCookie(res);

      res.status(200).json({
        accessToken: result.accessToken,
        accessTokenExpiresIn: result.accessTokenExpiresIn,
        csrfToken,
        user: result.user,
        organizations: result.organizations,
      });
    } catch (err) {
      next(err);
    }
  };

  refresh = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = refreshTokenBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid refresh payload');
      }
      const rawToken = String(req.cookies?.[REFRESH_COOKIE_NAME] ?? parsed.data.refreshToken ?? '');
      const result = await this.authService.refresh(rawToken, getMeta(req));
      setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt);
      const csrfToken = issueCsrfCookie(res);

      res.status(200).json({
        accessToken: result.accessToken,
        accessTokenExpiresIn: result.accessTokenExpiresIn,
        csrfToken,
        user: result.user,
        organizations: result.organizations,
      });
    } catch (err) {
      clearAuthCookies(res);
      next(err);
    }
  };

  logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
      await this.authService.logout(rawToken, req.auth?.userId, req.auth?.sessionId, getMeta(req));
      clearAuthCookies(res);
      res.status(200).json({ message: 'Logged out successfully' });
    } catch (err) {
      next(err);
    }
  };

  logoutAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }
      const result = await this.authService.logoutAll(req.auth.userId, getMeta(req));
      clearAuthCookies(res);
      res.status(200).json({ message: 'All sessions revoked', ...result });
    } catch (err) {
      next(err);
    }
  };

  verifyEmail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = verifyEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid verification token', parsed.error.flatten());
      }
      const result = await this.authService.verifyEmail(parsed.data.token, getMeta(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  resendVerification = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = resendVerificationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid email address', parsed.error.flatten());
      }
      const result = await this.authService.resendVerification(parsed.data.email, getMeta(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  forgotPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = forgotPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid email address', parsed.error.flatten());
      }
      const result = await this.authService.forgotPassword(parsed.data.email, getMeta(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  resetPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = resetPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid password reset payload', parsed.error.flatten());
      }
      const result = await this.authService.resetPassword(
        parsed.data.token,
        parsed.data.newPassword,
        getMeta(req),
      );
      clearAuthCookies(res);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
