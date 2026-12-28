import multer from 'multer';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { getEnv } from '../config/env.js';
import { AppError } from '../middleware/errors.js';
import type { DocumentController } from '../modules/documents/document.controller.js';

export function createDocumentsRouter(
  controller: DocumentController,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
): Router {
  const router = Router();
  const maxBytes = getEnv().MAX_UPLOAD_SIZE_MB * 1024 * 1024;

  const uploadMiddleware = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxBytes,
      files: 1,
    },
  }).single('file');

  const handleMultipart: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    uploadMiddleware(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(
            new AppError(
              413,
              'FILE_TOO_LARGE',
              `File exceeds maximum allowed size of ${getEnv().MAX_UPLOAD_SIZE_MB} MB`,
            ),
          );
        }
        return next(new AppError(400, 'UPLOAD_ERROR', err.message));
      }
      if (err) return next(err);
      next();
    });
  };

  // Every document operation requires authentication AND verified organization membership
  router.use(authenticate, requireOrganizationMembership);

  router.post('/upload', requirePermission('document:create'), handleMultipart, controller.upload);
  router.get('/', requirePermission('document:read'), controller.list);
  router.get('/:documentId', requirePermission('document:read'), controller.getOne);
  router.get('/:documentId/status', requirePermission('document:read'), controller.getStatus);
  router.get('/:documentId/content', requirePermission('document:read'), controller.getContent);
  router.get('/:documentId/download', requirePermission('document:read'), controller.download);
  router.post('/:documentId/reprocess', requirePermission('document:process'), controller.reprocess);
  router.delete('/:documentId', requirePermission('document:delete'), controller.remove);

  return router;
}
