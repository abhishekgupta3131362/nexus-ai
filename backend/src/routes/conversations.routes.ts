import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';
import type { CacheService } from '../services/cache.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const branchConvSchema = z.object({
  upToSequenceNumber: z.coerce.number().int().min(1).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

interface SharedChatSnapshot {
  title: string;
  createdAt: string;
  expiresAt: number;
  messages: Array<{ role: string; content: string; modelName?: string | null }>;
}

const SHARE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SHARED_CHATS = 120;
const sharedChatsStore = new Map<string, SharedChatSnapshot>();

export function saveSharedChatSnapshot(
  title: string,
  messages: Array<{ role: string; content: string; modelName?: string | null }>,
): { token: string; expiresAt: number } {
  const now = Date.now();
  for (const [t, snap] of sharedChatsStore.entries()) {
    if (now >= snap.expiresAt) sharedChatsStore.delete(t);
  }
  while (sharedChatsStore.size >= MAX_SHARED_CHATS) {
    const oldest = sharedChatsStore.keys().next().value;
    if (!oldest) break;
    sharedChatsStore.delete(oldest);
  }
  const token = crypto.randomBytes(18).toString('base64url');
  const expiresAt = now + SHARE_TTL_MS;
  sharedChatsStore.set(token, { title, createdAt: new Date().toISOString(), expiresAt, messages });
  return { token, expiresAt };
}

export function getSharedChatSnapshot(token: string): SharedChatSnapshot | null {
  const snap = sharedChatsStore.get(token);
  if (!snap) return null;
  if (Date.now() >= snap.expiresAt) {
    sharedChatsStore.delete(token);
    return null;
  }
  return snap;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createSharedConversationsPublicRouter(): Router {
  const router = Router();
  const shareLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  router.get('/:token', shareLimiter, (req, res) => {
    const snap = getSharedChatSnapshot(String(req.params.token ?? ''));
    if (!snap) {
      res
        .status(404)
        .type('html')
        .send(
          '<!DOCTYPE html><html><body style="font-family:system-ui;padding:48px;text-align:center;"><h2>Shared chat link expired or not found</h2><p>Ask the owner to share a fresh link from RockAI.</p></body></html>',
        );
      return;
    }

    if (req.query.format === 'json') {
      res.json(snap);
      return;
    }

    const cards = snap.messages
      .map((m) => {
        const isUser = m.role === 'USER';
        return `<div style="margin:14px 0;padding:14px 18px;border-radius:14px;background:${isUser ? '#18181b' : '#ffffff'};color:${isUser ? '#ffffff' : '#18181b'};border:1px solid ${isUser ? '#18181b' : '#e7e5e4'};white-space:pre-wrap;line-height:1.6;"><div style="font-size:11px;font-weight:700;opacity:0.7;margin-bottom:6px;">${isUser ? 'USER' : `ROCKAI${m.modelName ? ` • ${escapeHtml(m.modelName)}` : ''}`}</div>${escapeHtml(m.content)}</div>`;
      })
      .join('\n');

    res
      .status(200)
      .type('html')
      .send(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${escapeHtml(snap.title)} — RockAI Shared Chat</title></head><body style="margin:0;background:#fafaf9;font-family:system-ui,-apple-system,Segoe UI,sans-serif;"><div style="max-width:780px;margin:0 auto;padding:32px 18px;"><div style="border-left:4px solid #c96d1b;padding-left:14px;margin-bottom:24px;"><p style="margin:0;font-size:11px;font-weight:700;letter-spacing:1.2px;color:#c96d1b;">ROCKAI • SHARED CONVERSATION</p><h1 style="margin:4px 0;font-size:22px;color:#18181b;">${escapeHtml(snap.title)}</h1></div>${cards}<p style="margin-top:28px;font-size:11px;color:#71717a;text-align:center;">Read-only snapshot shared via RockAI</p></div></body></html>`,
      );
  });

  return router;
}

const createConvSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
});

const updateConvSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
});

const feedbackSchema = z.object({
  score: z.union([z.literal(-1), z.literal(1)]),
  note: z.string().trim().max(1000).optional(),
});

function assertUuid(raw: string | string[] | undefined, code: string): string {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val || !UUID_RE.test(val)) {
    throw new AppError(400, code, 'Invalid UUID format');
  }
  return val;
}

export function createConversationsRouter(
  prisma: PrismaClient,
  auditService: AuditService,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
  cache?: CacheService,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.post('/', requirePermission('document:read'), async (req, res, next) => {
    try {
      const parsed = createConvSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid conversation payload', parsed.error.flatten());
      }
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const conv = await prisma.conversation.create({
        data: {
          organizationId: orgId,
          userId,
          title: parsed.data.title ?? 'New Conversation',
        },
      });
      if (cache) await cache.bumpVersion(`convs:${orgId}:${userId}`);
      res.status(201).json(conv);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', requirePermission('document:read'), async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1));
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 30)));
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;

      let cacheKey: string | null = null;
      if (cache && !search) {
        const ver = await cache.getVersion(`convs:${orgId}:${userId}`);
        cacheKey = `convs:${orgId}:${userId}:v${ver}:p${page}:l${limit}`;
        const hit = await cache.getJson<{ data: unknown[]; pagination: unknown }>(cacheKey);
        if (hit.hit) {
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('X-Cache-Store', hit.store);
          res.json(hit.value);
          return;
        }
      }

      const where = {
        organizationId: orgId,
        userId,
        deletedAt: null,
        ...(search
          ? {
              OR: [
                { title: { contains: search, mode: 'insensitive' as const } },
                { messages: { some: { content: { contains: search, mode: 'insensitive' as const } } } },
              ],
            }
          : {}),
      };
      const [total, items] = await Promise.all([
        prisma.conversation.count({ where }),
        prisma.conversation.findMany({
          where,
          orderBy: [{ lastMessageAt: 'desc' }, { updatedAt: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]);
      const payload = {
        data: items,
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      };
      if (cache && cacheKey) {
        await cache.setJson(cacheKey, payload, 45);
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', cache.storeMode);
      }
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:conversationId', requirePermission('document:read'), async (req, res, next) => {
    try {
      const id = assertUuid(req.params.conversationId, 'INVALID_CONVERSATION_ID');
      const conv = await prisma.conversation.findFirst({
        where: {
          id,
          organizationId: req.auth!.organizationId!,
          userId: req.auth!.userId,
          deletedAt: null,
        },
      });
      if (!conv) {
        throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
      }
      res.json(conv);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:conversationId', requirePermission('document:read'), async (req, res, next) => {
    try {
      const id = assertUuid(req.params.conversationId, 'INVALID_CONVERSATION_ID');
      const parsed = updateConvSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid update payload', parsed.error.flatten());
      }
      const existing = await prisma.conversation.findFirst({
        where: {
          id,
          organizationId: req.auth!.organizationId!,
          userId: req.auth!.userId,
          deletedAt: null,
        },
      });
      if (!existing) {
        throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
      }
      const updated = await prisma.conversation.update({
        where: { id: existing.id },
        data: parsed.data,
      });
      if (cache) await cache.bumpVersion(`convs:${req.auth!.organizationId!}:${req.auth!.userId}`);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:conversationId', requirePermission('document:read'), async (req, res, next) => {
    try {
      const id = assertUuid(req.params.conversationId, 'INVALID_CONVERSATION_ID');
      const existing = await prisma.conversation.findFirst({
        where: {
          id,
          organizationId: req.auth!.organizationId!,
          userId: req.auth!.userId,
          deletedAt: null,
        },
      });
      if (!existing) {
        throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
      }
      await prisma.conversation.update({
        where: { id: existing.id },
        data: { deletedAt: new Date() },
      });
      await auditService.log({
        userId: req.auth!.userId,
        organizationId: req.auth!.organizationId!,
        action: 'conversation.deleted',
        resource: `conversation:${existing.id}`,
      });
      if (cache) {
        await Promise.all([
          cache.bumpVersion(`convs:${req.auth!.organizationId!}:${req.auth!.userId}`),
          cache.bumpVersion(`msgs:${existing.id}`),
        ]);
      }
      res.json({ deleted: true, id: existing.id });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:conversationId/messages', requirePermission('document:read'), async (req, res, next) => {
    try {
      const id = assertUuid(req.params.conversationId, 'INVALID_CONVERSATION_ID');
      const conv = await prisma.conversation.findFirst({
        where: {
          id,
          organizationId: req.auth!.organizationId!,
          userId: req.auth!.userId,
          deletedAt: null,
        },
      });
      if (!conv) {
        throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
      }

      let cacheKey: string | null = null;
      if (cache) {
        const ver = await cache.getVersion(`msgs:${conv.id}`);
        cacheKey = `msgs:${conv.id}:v${ver}`;
        const hit = await cache.getJson<{ data: unknown[] }>(cacheKey);
        if (hit.hit) {
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('X-Cache-Store', hit.store);
          res.json(hit.value);
          return;
        }
      }

      const messages = await prisma.message.findMany({
        where: { conversationId: conv.id },
        orderBy: { sequenceNumber: 'asc' },
        include: {
          citations: {
            orderBy: { citationIndex: 'asc' },
            include: {
              document: { select: { name: true, fileExtension: true } },
            },
          },
        },
      });

      const payload = {
        data: messages.map((m) => ({
          ...m,
          citations: m.citations.map((c) => ({
            id: c.id,
            citationIndex: c.citationIndex,
            documentId: c.documentId,
            documentName: c.document.name,
            fileExtension: c.document.fileExtension,
            chunkId: c.chunkId,
            pageNumber: c.pageNumber,
            sectionTitle: c.sectionTitle,
            quotedText: c.quotedText,
            relevanceScore: c.relevanceScore,
          })),
        })),
      };
      if (cache && cacheKey) {
        await cache.setJson(cacheKey, payload, 45);
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', cache.storeMode);
      }
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  // Branch conversation from any message into a fresh PostgreSQL conversation
  router.post('/:conversationId/branch', requirePermission('document:read'), async (req, res, next) => {
    try {
      const id = assertUuid(req.params.conversationId, 'INVALID_CONVERSATION_ID');
      const parsed = branchConvSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid branch payload', parsed.error.flatten());
      }
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const source = await prisma.conversation.findFirst({
        where: { id, organizationId: orgId, userId, deletedAt: null },
      });
      if (!source) {
        throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
      }

      const sourceMessages = await prisma.message.findMany({
        where: {
          conversationId: source.id,
          ...(parsed.data.upToSequenceNumber
            ? { sequenceNumber: { lte: parsed.data.upToSequenceNumber } }
            : {}),
        },
        orderBy: { sequenceNumber: 'asc' },
      });

      const branched = await prisma.$transaction(async (tx) => {
        const created = await tx.conversation.create({
          data: {
            organizationId: orgId,
            userId,
            title: (parsed.data.title || `Branch • ${source.title}`).slice(0, 200),
            summary: source.summary,
            lastMessageAt: new Date(),
          },
        });
        if (sourceMessages.length > 0) {
          await tx.message.createMany({
            data: sourceMessages.map((m, idx) => ({
              conversationId: created.id,
              role: m.role,
              content: m.content,
              status: m.status,
              sequenceNumber: idx + 1,
              modelProvider: m.modelProvider,
              modelName: m.modelName,
              evidenceStatus: m.evidenceStatus,
            })),
          });
        }
        return created;
      });

      if (cache) await cache.bumpVersion(`convs:${orgId}:${userId}`);
      res.status(201).json(branched);
    } catch (err) {
      next(err);
    }
  });

  // Create a public read-only share link for a conversation snapshot (7-day TTL)
  router.post('/:conversationId/share', requirePermission('document:read'), async (req, res, next) => {
    try {
      const id = assertUuid(req.params.conversationId, 'INVALID_CONVERSATION_ID');
      const conv = await prisma.conversation.findFirst({
        where: {
          id,
          organizationId: req.auth!.organizationId!,
          userId: req.auth!.userId,
          deletedAt: null,
        },
      });
      if (!conv) {
        throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
      }
      const messages = await prisma.message.findMany({
        where: { conversationId: conv.id, status: 'COMPLETED' },
        orderBy: { sequenceNumber: 'asc' },
        select: { role: true, content: true, modelName: true },
      });

      const saved = saveSharedChatSnapshot(conv.title, messages);
      const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
      const proto = forwardedProto || req.protocol || 'https';
      const host = req.get('host') || 'localhost:4000';
      const shareUrl = `${proto}://${host}/api/v1/shared-chats/${encodeURIComponent(saved.token)}`;

      res.status(201).json({
        token: saved.token,
        shareUrl,
        expiresAt: new Date(saved.expiresAt).toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createMessagesRouter(
  prisma: PrismaClient,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
  cache?: CacheService,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.post('/:messageId/feedback', requirePermission('document:read'), async (req, res, next) => {
    try {
      const messageId = assertUuid(req.params.messageId, 'INVALID_MESSAGE_ID');
      const parsed = feedbackSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid feedback payload', parsed.error.flatten());
      }

      const msg = await prisma.message.findUnique({
        where: { id: messageId },
        include: { conversation: true },
      });
      if (
        !msg ||
        msg.conversation.organizationId !== req.auth!.organizationId! ||
        msg.conversation.userId !== req.auth!.userId ||
        msg.conversation.deletedAt !== null
      ) {
        throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found');
      }

      const updated = await prisma.message.update({
        where: { id: msg.id },
        data: {
          feedbackScore: parsed.data.score,
          feedbackNote: parsed.data.note ?? null,
        },
      });
      if (cache) await cache.bumpVersion(`msgs:${msg.conversationId}`);
      res.json({ id: updated.id, feedbackScore: updated.feedbackScore, feedbackNote: updated.feedbackNote });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
