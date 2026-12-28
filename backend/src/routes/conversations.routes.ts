import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.post('/', requirePermission('document:read'), async (req, res, next) => {
    try {
      const parsed = createConvSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid conversation payload', parsed.error.flatten());
      }
      const conv = await prisma.conversation.create({
        data: {
          organizationId: req.auth!.organizationId!,
          userId: req.auth!.userId,
          title: parsed.data.title ?? 'New Conversation',
        },
      });
      res.status(201).json(conv);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', requirePermission('document:read'), async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1));
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 30)));
      const where = {
        organizationId: req.auth!.organizationId!,
        userId: req.auth!.userId,
        deletedAt: null,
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
      res.json({
        data: items,
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      });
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

      res.json({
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
      res.json({ id: updated.id, feedbackScore: updated.feedbackScore, feedbackNote: updated.feedbackNote });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
