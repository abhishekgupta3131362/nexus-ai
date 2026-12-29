import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import type { Logger } from '../config/logger.js';
import { AppError } from '../middleware/errors.js';
import type { CacheService } from '../services/cache.service.js';

const streamChatSchema = z.object({
  conversationId: z.string().uuid().optional(),
  content: z.string().trim().min(1).max(4000),
  mode: z.enum(['hybrid', 'semantic', 'keyword']).default('hybrid'),
  topK: z.coerce.number().int().min(1).max(12).default(6),
  allowGeneralKnowledge: z.boolean().optional(),
  provider: z.enum(['auto', 'gemini', 'groq', 'grok', 'xai', 'openrouter', 'openai']).optional(),
  model: z.string().trim().max(120).optional(),
});

function writeSse(res: Response, event: string, data: unknown): void {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

export function createChatRouter(
  prisma: PrismaClient,
  logger: Logger,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
  cache?: CacheService,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.get('/providers', requirePermission('document:read'), async (_req, res) => {
    const cacheKey = 'chat:providers';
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
      const upstream = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/chat/providers`, {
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
        await cache.setJson(cacheKey, payload, 300);
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', cache.storeMode);
      }
      res.json(payload);
    } catch {
      res.json({ data: [] });
    }
  });

  router.get('/usage', requirePermission('document:read'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      const agg = await prisma.message.aggregate({
        where: {
          role: 'ASSISTANT',
          conversation: { organizationId: orgId, deletedAt: null },
        },
        _sum: { inputTokens: true, outputTokens: true, totalTokens: true, estimatedCost: true },
        _count: { id: true },
      });
      res.json({
        organizationId: orgId,
        assistantMessages: agg._count.id,
        inputTokens: agg._sum.inputTokens ?? 0,
        outputTokens: agg._sum.outputTokens ?? 0,
        totalTokens: agg._sum.totalTokens ?? 0,
        estimatedCostUsd: agg._sum.estimatedCost ?? 0,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/stream', requirePermission('document:read'), async (req, res, next) => {
    const parsed = streamChatSchema.safeParse(req.body);
    if (!parsed.success) {
      return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid chat stream payload', parsed.error.flatten()));
    }

    const orgId = req.auth!.organizationId!;
    const userId = req.auth!.userId;
    const env = getEnv();

    let conv;
    let priorMessages: Array<{ role: string; content: string; sequenceNumber: number }> = [];
    try {
      if (parsed.data.conversationId) {
        // Fetch conversation check + prior history in parallel (saves 1 cross-region Neon RTT)
        const [foundConv, loadedHistory] = await Promise.all([
          prisma.conversation.findFirst({
            where: { id: parsed.data.conversationId, organizationId: orgId, userId, deletedAt: null },
          }),
          prisma.message.findMany({
            where: { conversationId: parsed.data.conversationId, status: 'COMPLETED' },
            orderBy: { sequenceNumber: 'asc' },
            take: 24,
          }),
        ]);
        if (!foundConv) {
          return next(new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found'));
        }
        conv = foundConv;
        priorMessages = loadedHistory;
      } else {
        const title = parsed.data.content.replace(/\s+/g, ' ').slice(0, 64) || 'New Conversation';
        conv = await prisma.conversation.create({
          data: { organizationId: orgId, userId, title },
        });
        priorMessages = [];
      }
    } catch (err) {
      return next(err);
    }

    const lastSeq = priorMessages[priorMessages.length - 1]?.sequenceNumber ?? 0;

    // Create USER + ASSISTANT placeholder rows in parallel (saves 1 cross-region Neon RTT)
    const [, assistantMsg] = await Promise.all([
      prisma.message.create({
        data: {
          conversationId: conv.id,
          role: 'USER',
          content: parsed.data.content,
          status: 'COMPLETED',
          sequenceNumber: lastSeq + 1,
        },
      }),
      prisma.message.create({
        data: {
          conversationId: conv.id,
          role: 'ASSISTANT',
          content: '',
          status: 'STREAMING',
          sequenceNumber: lastSeq + 2,
        },
      }),
    ]);

    // Switch response to SSE
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    let clientClosed = false;
    let persistedFinal = false;

    res.on('close', () => {
      if (!res.writableEnded && !persistedFinal) {
        clientClosed = true;
        abortController.abort();
      }
    });

    writeSse(res, 'conversation_ready', {
      conversationId: conv.id,
      title: conv.title,
      messageId: assistantMsg.id,
    });

    try {
      const upstream = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Request-Id': String(req.id ?? ''),
          ...(env.INTERNAL_SERVICE_SECRET ? { 'X-Internal-Secret': env.INTERNAL_SERVICE_SECRET } : {}),
        },
        body: JSON.stringify({
          conversationId: conv.id,
          messageId: assistantMsg.id,
          organizationId: orgId,
          query: parsed.data.content,
          history: priorMessages.map((m) => ({ role: m.role, content: m.content })),
          summary: conv.summary ?? '',
          mode: parsed.data.mode,
          topK: parsed.data.topK,
          allowGeneralKnowledge: parsed.data.allowGeneralKnowledge,
          provider: parsed.data.provider,
          model: parsed.data.model,
          requestId: String(req.id ?? ''),
        }),
        signal: abortController.signal,
      });

      if (!upstream.ok || !upstream.body) {
        throw new Error(`AI streaming service returned ${upstream.status}`);
      }

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let partialText = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const lines = frame.split('\n');
          const eventLine = lines.find((l) => l.startsWith('event:'));
          const dataLine = lines.find((l) => l.startsWith('data:'));
          if (!eventLine || !dataLine) continue;

          const eventName = eventLine.slice(6).trim();
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (eventName === 'token' && typeof payload.delta === 'string') {
            partialText += payload.delta;
          }

          if (eventName === 'message_completed') {
            const finalContent = String(payload.content ?? partialText);
            const usage = (payload.usage ?? {}) as Record<string, number>;
            const rawCitations = Array.isArray(payload.citations)
              ? (payload.citations as Array<Record<string, unknown>>)
              : [];

            // Verify every cited document actually belongs to caller's organization before saving
            const validDocs = await prisma.document.findMany({
              where: {
                organizationId: orgId,
                deletedAt: null,
                id: { in: rawCitations.map((c) => String(c.documentId)) },
              },
              select: { id: true },
            });
            const allowedDocIds = new Set(validDocs.map((d) => d.id));
            const safeCitations = rawCitations.filter((c) => allowedDocIds.has(String(c.documentId)));

            await prisma.$transaction(async (tx) => {
              await tx.message.update({
                where: { id: assistantMsg.id },
                data: {
                  content: finalContent,
                  status: 'COMPLETED',
                  rewrittenQuery: typeof payload.rewrittenQuery === 'string' ? payload.rewrittenQuery : null,
                  modelProvider: typeof payload.provider === 'string' ? payload.provider : null,
                  modelName: typeof payload.model === 'string' ? payload.model : null,
                  inputTokens: usage.inputTokens ?? 0,
                  outputTokens: usage.outputTokens ?? 0,
                  totalTokens: usage.totalTokens ?? 0,
                  latencyMs: typeof payload.latencyMs === 'number' ? payload.latencyMs : null,
                  firstTokenMs: typeof payload.firstTokenMs === 'number' ? payload.firstTokenMs : null,
                  evidenceStatus: typeof payload.evidenceStatus === 'string' ? payload.evidenceStatus : null,
                },
              });

              if (safeCitations.length > 0) {
                await tx.messageCitation.createMany({
                  data: safeCitations.map((c) => ({
                    messageId: assistantMsg.id,
                    documentId: String(c.documentId),
                    chunkId: String(c.chunkId),
                    documentVersionId: c.documentVersionId ? String(c.documentVersionId) : null,
                    citationIndex: Number(c.citationIndex),
                    pageNumber: Number(c.pageNumber ?? 1),
                    sectionTitle: typeof c.sectionTitle === 'string' ? c.sectionTitle : null,
                    quotedText: String(c.quotedText ?? '').slice(0, 1000),
                    relevanceScore: Number(c.relevanceScore ?? 0),
                  })),
                  skipDuplicates: true,
                });
              }

              await tx.conversation.update({
                where: { id: conv.id },
                data: {
                  lastMessageAt: new Date(),
                  ...(typeof payload.updatedSummary === 'string' && payload.updatedSummary.trim()
                    ? { summary: payload.updatedSummary.trim() }
                    : {}),
                },
              });
            });

            persistedFinal = true;
            if (cache) {
              await Promise.all([
                cache.bumpVersion(`convs:${orgId}:${userId}`),
                cache.bumpVersion(`msgs:${conv.id}`),
              ]);
            }
            writeSse(res, eventName, { ...payload, citations: safeCitations });
            continue;
          }

          if (eventName === 'error') {
            persistedFinal = true;
            await prisma.message.update({
              where: { id: assistantMsg.id },
              data: { status: 'FAILED', content: partialText || 'Generation failed.' },
            });
          }

          writeSse(res, eventName, payload);
        }
      }

      if (!persistedFinal) {
        await prisma.message.update({
          where: { id: assistantMsg.id },
          data: { status: clientClosed ? 'CANCELLED' : 'FAILED', content: partialText },
        });
      }
    } catch (err) {
      if (clientClosed) {
        await prisma.message.update({
          where: { id: assistantMsg.id },
          data: { status: 'CANCELLED' },
        });
      } else {
        logger.error({ err: err instanceof Error ? err.message : 'unknown', convId: conv.id }, 'SSE stream failed');
        await prisma.message.update({
          where: { id: assistantMsg.id },
          data: { status: 'FAILED', content: 'Streaming error occurred.' },
        });
        writeSse(res, 'error', {
          code: 'STREAM_FAILED',
          message: 'Streaming connection to AI service failed.',
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return router;
}
