import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import type { Logger } from '../config/logger.js';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';
import type { CacheService } from '../services/cache.service.js';

const IMAGE_PROVIDER_VALUES = [
  'wikimedia',
  'nvidia_kontext',
  'nvidia_sd35',
  'zhipu',
  'aihorde',
  'replicate',
  'cloudflare',
  'openrouter',
  'openai',
  'gemini',
  'huggingface',
  'pollinations',
] as const;

const generateImageSchema = z.object({
  prompt: z.string().trim().min(1, 'Prompt is required').max(1500, 'Prompt is too long'),
  aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).default('1:1'),
  provider: z.enum(['auto', ...IMAGE_PROVIDER_VALUES]).default('auto'),
  model: z.string().trim().max(120).optional(),
  imageDataUrl: z
    .string()
    .max(12_000_000)
    .refine(
      (v) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
      'imageDataUrl must be a valid base64 PNG/JPEG/WEBP data URL',
    )
    .optional(),
});

const saveImageSchema = z.object({
  prompt: z.string().trim().min(1).max(1500),
  aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).default('1:1'),
  provider: z.enum(IMAGE_PROVIDER_VALUES),
  model: z.string().trim().min(1).max(120),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  width: z.coerce.number().int().min(64).max(4096),
  height: z.coerce.number().int().min(64).max(4096),
  latencyMs: z.coerce.number().int().min(0).max(300000).default(0),
  imageDataUrl: z
    .string()
    .min(32)
    .max(12_000_000)
    .refine(
      (v) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
      'imageDataUrl must be a valid base64 PNG/JPEG/WEBP data URL',
    ),
});

const listGalleryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(24).default(12),
  search: z.string().trim().max(200).optional(),
  provider: z.enum(IMAGE_PROVIDER_VALUES).optional(),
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
  cache?: CacheService,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.get('/providers', requirePermission('document:read'), async (_req, res) => {
    const cacheKey = 'images:providers';
    if (cache) {
      const hit = await cache.getJson<{ data: unknown[] }>(cacheKey);
      if (hit.hit) {
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('X-Cache-Store', hit.store);
        res.json(hit.value);
        return;
      }
    }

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
      const payload = (await upstream.json()) as { data: unknown[] };
      if (cache && Array.isArray(payload.data) && payload.data.length > 0) {
        await cache.setJson(cacheKey, payload, 30);
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', cache.storeMode);
      }
      res.json(payload);
    } catch {
      res.json({ data: [] });
    }
  });

  // List saved gallery images for the caller's active organization (Redis cached 60s, O(1) versioned)
  router.get('/', requirePermission('document:read'), async (req, res, next) => {
    try {
      const parsed = listGalleryQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid gallery query params', parsed.error.flatten()));
      }
      const orgId = req.auth!.organizationId!;
      const { page, limit, search, provider, favoritesOnly } = parsed.data;

      let cacheKey: string | null = null;
      if (cache) {
        const ver = await cache.getVersion(`gallery:${orgId}`);
        cacheKey = `gallery:${orgId}:v${ver}:p${page}:l${limit}:pr${provider ?? 'all'}:f${favoritesOnly ? 1 : 0}:q${(search ?? '').toLowerCase()}`;
        const hit = await cache.getJson<{ data: unknown[]; pagination: unknown }>(cacheKey);
        if (hit.hit) {
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('X-Cache-Store', hit.store);
          res.json(hit.value);
          return;
        }
      }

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

      const payload = {
        data: items,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      };
      if (cache && cacheKey) {
        await cache.setJson(cacheKey, payload, 60);
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', cache.storeMode);
      }
      res.json(payload);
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
          ...(parsed.data.imageDataUrl ? { imageDataUrl: parsed.data.imageDataUrl } : {}),
          organizationId: orgId,
          requestId: String(req.id ?? ''),
        }),
        signal: AbortSignal.timeout(90000),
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
        fallbackNotice?: string;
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
      if (cache) await cache.bumpVersion(`gallery:${orgId}`);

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
        ...(data.fallbackNotice ? { fallbackNotice: data.fallbackNotice } : {}),
      });
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : 'unknown', orgId },
        'Image generation upstream call failed',
      );
      next(new AppError(502, 'IMAGE_GEN_UNAVAILABLE', 'Image generation service is unreachable or timed out.'));
    }
  });

  // Save a client-fetched fallback image (e.g. browser-direct Pollinations on user IP) into Gallery
  router.post('/save', imageGenLimiter, requirePermission('document:read'), async (req, res, next) => {
    try {
      const parsed = saveImageSchema.safeParse(req.body);
      if (!parsed.success) {
        return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid image save payload', parsed.error.flatten()));
      }
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const saved = await prisma.generatedImage.create({
        data: {
          organizationId: orgId,
          userId,
          prompt: parsed.data.prompt,
          aspectRatio: parsed.data.aspectRatio,
          provider: parsed.data.provider,
          model: parsed.data.model,
          mimeType: parsed.data.mimeType,
          width: parsed.data.width,
          height: parsed.data.height,
          latencyMs: parsed.data.latencyMs,
          imageDataUrl: parsed.data.imageDataUrl,
        },
      });
      await auditService.log({
        userId,
        organizationId: orgId,
        action: 'image:generate',
        resource: `image:${saved.id}:${parsed.data.provider}:${parsed.data.model}`,
        meta: {
          ipAddress: req.ip ?? null,
          userAgent: req.get('user-agent') ?? null,
        },
      });
      if (cache) await cache.bumpVersion(`gallery:${orgId}`);
      res.status(201).json(saved);
    } catch (err) {
      next(err);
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
      if (cache) await cache.bumpVersion(`gallery:${orgId}`);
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
      if (cache) await cache.bumpVersion(`gallery:${orgId}`);
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
