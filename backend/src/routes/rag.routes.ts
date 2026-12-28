import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { AppError } from '../middleware/errors.js';

const ragQuerySchema = z.object({
  query: z.string().trim().min(2).max(2000),
  mode: z.enum(['hybrid', 'semantic', 'keyword']).default('hybrid'),
  topK: z.coerce.number().int().min(1).max(12).default(6),
});

export function createRagRouter(
  _prisma: PrismaClient,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.post('/query', requirePermission('document:read'), async (req, res, next) => {
    try {
      const parsed = ragQuerySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid RAG query', parsed.error.flatten());
      }

      const env = getEnv();
      const orgId = req.auth!.organizationId!;

      const resp = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/rag/query`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(env.INTERNAL_SERVICE_SECRET ? { 'X-Internal-Secret': env.INTERNAL_SERVICE_SECRET } : {}),
        },
        body: JSON.stringify({
          organizationId: orgId,
          query: parsed.data.query,
          mode: parsed.data.mode,
          topK: parsed.data.topK,
        }),
        signal: AbortSignal.timeout(45_000),
      });

      if (!resp.ok) {
        const text = await resp.text();
        throw new AppError(502, 'RAG_SERVICE_ERROR', `AI RAG service error: ${text.slice(0, 200)}`);
      }

      const data = await resp.json();
      res.json(data);
    } catch (err) {
      if (err instanceof AppError) return next(err);
      next(
        new AppError(
          503,
          'AI_SERVICE_UNAVAILABLE',
          'Python AI Service (Vector RAG) is currently unavailable. Please ensure ai-service is running on port 8000.',
        ),
      );
    }
  });

  return router;
}
