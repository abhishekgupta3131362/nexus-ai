import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import type { Logger } from '../config/logger.js';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';

const generateImageSchema = z.object({
  prompt: z.string().trim().min(1, 'Prompt is required').max(1500, 'Prompt is too long'),
  aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).default('1:1'),
  provider: z.enum(['auto', 'openai', 'gemini', 'huggingface', 'pollinations']).default('auto'),
  model: z.string().trim().max(120).optional(),
});

const imageGenLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => getEnv().NODE_ENV === 'test',
  handler: (_req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many image generation requests. Please wait a minute and try again.',
        requestId: String(res.getHeader('X-Request-Id') ?? 'unknown'),
      },
    });
  },
});

export function createImagesRouter(
  auditService: AuditService,
  logger: Logger,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.get('/providers', requirePermission('document:read'), async (_req, res) => {
    const env = getEnv();
    try {
      const upstream = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/images/providers`, {
        method: 'GET',
        headers: {
          ...(env.INTERNAL_SERVICE_SECRET ? { 'X-Internal-Secret': env.INTERNAL_SERVICE_SECRET } : {}),
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!upstream.ok) {
        res.json({ data: [] });
        return;
      }
      res.json(await upstream.json());
    } catch {
      res.json({ data: [] });
    }
  });

  router.post('/generate', imageGenLimiter, requirePermission('document:read'), async (req, res, next) => {
    const parsed = generateImageSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid image generation payload', parsed.error.flatten()));
    }

    const orgId = req.auth!.organizationId!;
    const userId = req.auth!.userId;
    const env = getEnv();

    try {
      const upstream = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/images/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Request-Id': String(req.id ?? ''),
          ...(env.INTERNAL_SERVICE_SECRET ? { 'X-Internal-Secret': env.INTERNAL_SERVICE_SECRET } : {}),
        },
        body: JSON.stringify({
          prompt: parsed.data.prompt,
          aspectRatio: parsed.data.aspectRatio,
          provider: parsed.data.provider,
          model: parsed.data.model,
          organizationId: orgId,
          requestId: String(req.id ?? ''),
        }),
        signal: AbortSignal.timeout(65000),
      });

      if (!upstream.ok) {
        const body = (await upstream.json().catch(() => null)) as { detail?: string } | null;
        const msg = body?.detail || `Image service returned HTTP ${upstream.status}`;
        return next(new AppError(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502, 'IMAGE_GEN_FAILED', msg));
      }

      const data = (await upstream.json()) as {
        imageDataUrl: string;
        mimeType: string;
        provider: string;
        model: string;
        prompt: string;
        width: number;
        height: number;
        latencyMs: number;
      };

      await auditService.log({
        userId,
        organizationId: orgId,
        action: 'image:generate',
        resource: `image:${data.provider}:${data.model}`,
        meta: {
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
      });

      res.json(data);
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : 'unknown', orgId },
        'Image generation upstream call failed',
      );
      next(new AppError(502, 'IMAGE_GEN_UNAVAILABLE', 'Image generation service is unreachable or timed out.'));
    }
  });

  return router;
}
