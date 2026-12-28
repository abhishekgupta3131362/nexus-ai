import { Router, type RequestHandler } from 'express';
import { issueCsrfCookie, verifyCsrf } from '../middleware/csrf.middleware.js';
import {
  authLoginLimiter,
  authRegisterLimiter,
  authSensitiveLimiter,
} from '../middleware/rateLimit.middleware.js';
import type { AuthController } from '../modules/auth/auth.controller.js';

export function createAuthRouter(
  controller: AuthController,
  authenticate: RequestHandler,
  optionalAuthenticate: RequestHandler,
): Router {
  const router = Router();

  router.get('/csrf-token', (_req, res) => {
    const csrfToken = issueCsrfCookie(res);
    res.json({ csrfToken });
  });

  router.post('/register', authRegisterLimiter, controller.register);
  router.post('/login', authLoginLimiter, controller.login);
  router.post('/refresh', verifyCsrf, controller.refresh);
  router.post('/logout', optionalAuthenticate, verifyCsrf, controller.logout);
  router.post('/logout-all', authenticate, controller.logoutAll);
  router.post('/verify-email', controller.verifyEmail);
  router.post('/resend-verification', authSensitiveLimiter, controller.resendVerification);
  router.post('/forgot-password', authSensitiveLimiter, controller.forgotPassword);
  router.post('/reset-password', authSensitiveLimiter, controller.resetPassword);

  return router;
}
