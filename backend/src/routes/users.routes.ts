import { Router, type RequestHandler } from 'express';
import { AppError } from '../middleware/errors.js';
import type { SessionService } from '../services/session.service.js';
import type { UserService } from '../services/user.service.js';
import { updateProfileSchema } from '../validators/auth.validators.js';

export function createUsersRouter(
  userService: UserService,
  sessionService: SessionService,
  authenticate: RequestHandler,
): Router {
  const router = Router();

  router.use(authenticate);

  router.get('/me', async (req, res, next) => {
    try {
      const [user, organizations] = await Promise.all([
        userService.getSafeUserById(req.auth!.userId),
        userService.getUserOrganizations(req.auth!.userId),
      ]);
      res.json({ user, organizations });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/me', async (req, res, next) => {
    try {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid profile update payload', parsed.error.flatten());
      }
      const user = await userService.updateProfile(req.auth!.userId, parsed.data.name);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me/sessions', async (req, res, next) => {
    try {
      const sessions = await sessionService.listActiveSessions(req.auth!.userId);
      res.json({
        currentSessionId: req.auth!.sessionId,
        sessions,
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/me/sessions/:sessionId', async (req, res, next) => {
    try {
      await sessionService.revokeSessionById(String(req.params.sessionId), req.auth!.userId);
      res.json({ message: 'Session revoked' });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
