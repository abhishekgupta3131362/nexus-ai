import type { PrismaClient } from '@prisma/client';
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

const listGalleryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(24).default(12),
  search: z.string().trim().max(200).optional(),
  provider: z.enum(['openai', 'gemini', 'huggingface', 'pollinations']).optional(),
  favoritesOnly: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
});

const favoriteBodySchema = z.object({
  isFavorite: z.boolean(),
});

const uuidSchema = z.string().uuid();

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
  prisma: PrismaClient,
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

  // List saved gallery images for the caller's active organization
  router.get('/', requirePermission('document:read'), async (req, res, next) => {
    try {
      const parsed = listGalleryQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid gallery query params', parsed.error.flatten()));
      }
      const orgId = req.auth!.organizationId!;
      const { page, limit, search, provider, favoritesOnly } = parsed.data;
      const where: Record<string, unknown> = { organizationId: orgId };
      if (provider) where.provider = provider;
      if (favoritesOnly) where.isFavorite = true;
      if (search && search.length > 0) {
        where.prompt = { contains: search, mode: 'insensitive' };
      }

      const [items, total] = await Promise.all([
        prisma.generatedImage.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        prisma.generatedImage.count({ where }),
      ]);

      res.json({
        data: items,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Generate an image and persist it automatically to the organization's gallery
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
        return next(
          new AppError(
            upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502,
            'IMAGE_GEN_FAILED',
            msg,
          ),
        );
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

      const saved = await prisma.generatedImage.create({
        data: {
          organizationId: orgId,
          userId,
          prompt: data.prompt,
          aspectRatio: parsed.data.aspectRatio,
          provider: data.provider,
          model: data.model,
          mimeType: data.mimeType,
          width: data.width,
          height: data.height,
          latencyMs: data.latencyMs,
          imageDataUrl: data.imageDataUrl,
        },
      });

      await auditService.log({
        userId,
        organizationId: orgId,
        action: 'image:generate',
        resource: `image:${saved.id}:${data.provider}:${data.model}`,
        meta: {
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
      });

      res.status(201).json({
        id: saved.id,
        imageDataUrl: saved.imageDataUrl,
        mimeType: saved.mimeType,
        provider: saved.provider,
        model: saved.model,
        prompt: saved.prompt,
        aspectRatio: saved.aspectRatio,
        width: saved.width,
        height: saved.height,
        latencyMs: saved.latencyMs,
        isFavorite: saved.isFavorite,
        createdAt: saved.createdAt,
      });
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : 'unknown', orgId },
        'Image generation upstream call failed',
      );
      next(new AppError(502, 'IMAGE_GEN_UNAVAILABLE', 'Image generation service is unreachable or timed out.'));
    }
  });

  // Toggle favorite flag on a saved gallery image
  router.patch('/:imageId/favorite', requirePermission('document:read'), async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.imageId);
      if (!idParsed.success) {
        return next(new AppError(400, 'INVALID_IMAGE_ID', 'Invalid image ID'));
      }
      const parsed = favoriteBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid favorite payload', parsed.error.flatten()));
      }
      const orgId = req.auth!.organizationId!;
      const existing = await prisma.generatedImage.findFirst({
        where: { id: idParsed.data, organizationId: orgId },
      });
      if (!existing) {
        return next(new AppError(404, 'IMAGE_NOT_FOUND', 'Gallery image not found'));
      }
      const updated = await prisma.generatedImage.update({
        where: { id: existing.id },
        data: { isFavorite: parsed.data.isFavorite },
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  // Delete a saved gallery image (scoped strictly to organizationId)
  router.delete('/:imageId', requirePermission('document:read'), async (req, res, next) => {
    try {
      const idParsed = uuidSchema.safeParse(req.params.imageId);
      if (!idParsed.success) {
        return next(new AppError(400, 'INVALID_IMAGE_ID', 'Invalid image ID'));
      }
      const orgId = req.auth!.organizationId!;
      const deleted = await prisma.generatedImage.deleteMany({
        where: { id: idParsed.data, organizationId: orgId },
      });
      if (deleted.count === 0) {
        return next(new AppError(404, 'IMAGE_NOT_FOUND', 'Gallery image not found'));
      }
      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: 'image:delete',
        resource: `image:${idParsed.data}`,
        meta: {
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
      });
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
