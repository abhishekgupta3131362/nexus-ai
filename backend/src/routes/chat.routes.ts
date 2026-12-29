import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import type { Logger } from '../config/logger.js';
import { AppError } from '../middleware/errors.js';
import type { CacheService } from '../services/cache.service.js';
import {
  classifyTaskRoute,
  hasDirectLlmConfigured,
  hasDirectProviderConfigured,
  hasDirectVisionConfigured,
  listDirectLlmProviders,
  runMultiModelCouncil,
  streamDirectLlm,
} from '../services/directLlm.service.js';

const compareChatSchema = z.object({
  conversationId: z.string().uuid().optional(),
  content: z.string().trim().min(1).max(4000),
  maxModels: z.coerce.number().int().min(2).max(3).default(3),
});

const streamChatSchema = z.object({
  conversationId: z.string().uuid().optional(),
  content: z.string().trim().min(1).max(4000),
  mode: z.enum(['hybrid', 'semantic', 'keyword']).default('hybrid'),
  topK: z.coerce.number().int().min(1).max(12).default(6),
  allowGeneralKnowledge: z.boolean().optional(),
  voiceMode: z.boolean().optional(),
  provider: z.enum(['auto', 'gemini', 'groq', 'grok', 'xai', 'nvidia', 'kimi', 'openrouter', 'openai']).optional(),
  model: z.string().trim().max(120).optional(),
  imageDataUrl: z
    .string()
    .max(7_000_000)
    .refine(
      (v) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
      'imageDataUrl must be a valid base64 PNG/JPEG/WEBP data URL',
    )
    .optional(),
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
        res.json({ data: listDirectLlmProviders() });
        return;
      }
      const payload = (await upstream.json()) as { data: Array<{ id: string; available: boolean }> };
      const localProviders = listDirectLlmProviders();
      const merged = localProviders.map((lp) => {
        const up = payload.data?.find((u) => u.id === lp.id);
        return { ...lp, available: Boolean(lp.available || up?.available) };
      });
      const result = { data: merged };
      if (cache) {
        await cache.setJson(cacheKey, result, 120);
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', cache.storeMode);
      }
      res.json(result);
    } catch {
      res.json({ data: listDirectLlmProviders() });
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

  router.post('/compare', requirePermission('document:read'), async (req, res, next) => {
    try {
      const parsed = compareChatSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid comparison request', parsed.error.flatten());
      }

      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const conv = parsed.data.conversationId
        ? await prisma.conversation.findFirst({
            where: { id: parsed.data.conversationId, organizationId: orgId, userId, deletedAt: null },
          })
        : await prisma.conversation.create({
            data: { organizationId: orgId, userId, title: `Council: ${parsed.data.content.slice(0, 72)}` },
          });

      if (!conv) {
        throw new AppError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
      }

      const priorMessages = await prisma.message.findMany({
        where: { conversationId: conv.id, status: 'COMPLETED' },
        orderBy: { sequenceNumber: 'desc' },
        take: 10,
      });
      priorMessages.reverse();

      const lastSeq = await prisma.message.aggregate({
        where: { conversationId: conv.id },
        _max: { sequenceNumber: true },
      });
      const nextSeq = (lastSeq._max.sequenceNumber ?? 0) + 1;

      await prisma.message.create({
        data: {
          conversationId: conv.id,
          role: 'USER',
          content: parsed.data.content,
          status: 'COMPLETED',
          sequenceNumber: nextSeq,
        },
      });

      const council = await runMultiModelCouncil({
        history: priorMessages.map((m) => ({
          role: m.role as 'USER' | 'ASSISTANT' | 'SYSTEM' | 'TOOL',
          content: m.content,
        })),
        query: parsed.data.content,
        maxModels: parsed.data.maxModels,
        signal: AbortSignal.timeout(60_000),
      });

      const assistantMsg = await prisma.message.create({
        data: {
          conversationId: conv.id,
          role: 'ASSISTANT',
          content: council.evaluation.unifiedAnswer,
          status: 'COMPLETED',
          sequenceNumber: nextSeq + 1,
          modelProvider: 'council',
          modelName: `multi-model (${council.results.filter((r) => r.content).length})`,
          latencyMs: council.totalLatencyMs,
          evidenceStatus: 'multi_model_consensus',
        },
      });

      await prisma.conversation.update({
        where: { id: conv.id },
        data: { lastMessageAt: new Date() },
      });
      if (cache) {
        await Promise.all([
          cache.bumpVersion(`convs:${orgId}:${userId}`),
          cache.bumpVersion(`msgs:${conv.id}`),
        ]);
      }

      res.status(200).json({
        conversationId: conv.id,
        messageId: assistantMsg.id,
        ...council,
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

    // Check fast path: if org has ZERO indexed chunks AND backend has a direct LLM key,
    // stream straight from Groq/Gemini/OpenRouter (~300–700ms TTFT, skips Python cold starts!).
    let orgHasChunks = true;
    const chunkCountKey = `org_chunk_count:${orgId}`;
    try {
      const cachedCount = cache ? await cache.getJson<number>(chunkCountKey) : { hit: false as const };
      if (cachedCount.hit) {
        orgHasChunks = cachedCount.value > 0;
      } else {
        const cnt = await prisma.documentChunk.count({
          where: { organizationId: orgId, document: { deletedAt: null } },
        });
        orgHasChunks = cnt > 0;
        if (cache) await cache.setJson(chunkCountKey, cnt, 120);
      }
    } catch {
      orgHasChunks = true;
    }

    const hasScreenshot = Boolean(parsed.data.imageDataUrl);
    // Real Anti-Hallucination Guard: when Strict Docs Only (allowGeneralKnowledge=false)
    // is active and the workspace has ZERO indexed document chunks, refuse honestly
    // instead of answering from unverified general LLM memory.
    if (parsed.data.allowGeneralKnowledge === false && !orgHasChunks && !hasScreenshot) {
      const refusal =
        'Strict Docs Only mode is turned on, and no searchable document text was found in your workspace yet. Turn off Strict Docs Only to talk normally, or upload a readable PDF/TXT document to the Knowledge Base.';
      await prisma.$transaction(async (tx) => {
        await tx.message.update({
          where: { id: assistantMsg.id },
          data: {
            content: refusal,
            status: 'COMPLETED',
            modelProvider: 'rockai-guard',
            modelName: 'strict-grounding',
            evidenceStatus: 'no_evidence',
            latencyMs: 1,
            firstTokenMs: 1,
          },
        });
        await tx.conversation.update({
          where: { id: conv.id },
          data: { lastMessageAt: new Date() },
        });
      });
      persistedFinal = true;
      if (cache) {
        await Promise.all([
          cache.bumpVersion(`convs:${orgId}:${userId}`),
          cache.bumpVersion(`msgs:${conv.id}`),
        ]);
      }
      writeSse(res, 'token', { conversationId: conv.id, messageId: assistantMsg.id, delta: refusal });
      writeSse(res, 'message_completed', {
        conversationId: conv.id,
        messageId: assistantMsg.id,
        content: refusal,
        citations: [],
        evidenceStatus: 'no_evidence',
        provider: 'rockai-guard',
        model: 'strict-grounding',
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        latencyMs: 1,
        firstTokenMs: 1,
      });
      return;
    }

    const explicitProvider =
      parsed.data.provider && parsed.data.provider !== 'auto' ? parsed.data.provider : undefined;
    const backendHasRequestedProvider = !explicitProvider || hasDirectProviderConfigured(explicitProvider);
    const useDirectFastPath = hasScreenshot
      ? hasDirectVisionConfigured()
      : hasDirectLlmConfigured() && !orgHasChunks && backendHasRequestedProvider;

    const persistCompletedMessage = async (
      finalContent: string,
      meta: {
        rewrittenQuery?: string | null;
        provider?: string | null;
        model?: string | null;
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
        latencyMs?: number | null;
        firstTokenMs?: number | null;
        evidenceStatus?: string | null;
        updatedSummary?: string | null;
        safeCitations?: Array<Record<string, unknown>>;
      },
    ) => {
      const safeCitations = meta.safeCitations ?? [];
      await prisma.$transaction(async (tx) => {
        await tx.message.update({
          where: { id: assistantMsg.id },
          data: {
            content: finalContent,
            status: 'COMPLETED',
            rewrittenQuery: meta.rewrittenQuery ?? null,
            modelProvider: meta.provider ?? null,
            modelName: meta.model ?? null,
            inputTokens: meta.inputTokens ?? 0,
            outputTokens: meta.outputTokens ?? 0,
            totalTokens: meta.totalTokens ?? 0,
            latencyMs: meta.latencyMs ?? null,
            firstTokenMs: meta.firstTokenMs ?? null,
            evidenceStatus: meta.evidenceStatus ?? null,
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
            ...(meta.updatedSummary?.trim() ? { summary: meta.updatedSummary.trim() } : {}),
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
    };

    try {
      const taskRoute = classifyTaskRoute(parsed.data.content);
      if (useDirectFastPath) {
        if (!parsed.data.provider || parsed.data.provider === 'auto') {
          writeSse(res, 'status', { message: `Auto-routed: ${taskRoute.label}` });
        }
        let directEmitted = false;
        try {
          const directRes = await streamDirectLlm({
            history: priorMessages.map((m) => ({
              role: m.role as 'USER' | 'ASSISTANT' | 'SYSTEM' | 'TOOL',
              content: m.content,
            })),
            query: parsed.data.content,
            preferredProvider: parsed.data.provider,
            imageDataUrl: parsed.data.imageDataUrl,
            voiceMode: parsed.data.voiceMode,
            signal: abortController.signal,
            onDelta: (delta) => {
              directEmitted = true;
              writeSse(res, 'token', { conversationId: conv.id, messageId: assistantMsg.id, delta });
            },
          });
          await persistCompletedMessage(directRes.content, {
            provider: directRes.provider,
            model: directRes.model,
            inputTokens: directRes.inputTokens,
            outputTokens: directRes.outputTokens,
            totalTokens: directRes.totalTokens,
            latencyMs: directRes.latencyMs,
            firstTokenMs: directRes.firstTokenMs,
            evidenceStatus: 'general_fast_path',
          });
          if (directRes.fallbackNotice) {
            logger.warn({ notice: directRes.fallbackNotice, convId: conv.id }, 'Direct LLM fell back to secondary provider');
          }
          writeSse(res, 'message_completed', {
            conversationId: conv.id,
            messageId: assistantMsg.id,
            content: directRes.content,
            citations: [],
            evidenceStatus: directRes.fallbackNotice ? `fallback:${directRes.fallbackNotice}` : 'general_fast_path',
            provider: directRes.provider,
            model: directRes.fallbackNotice ? `${directRes.model} (${directRes.fallbackNotice})` : directRes.model,
            usage: {
              inputTokens: directRes.inputTokens,
              outputTokens: directRes.outputTokens,
              totalTokens: directRes.totalTokens,
            },
            latencyMs: directRes.latencyMs,
            firstTokenMs: directRes.firstTokenMs,
          });
          return;
        } catch (directErr) {
          if (abortController.signal.aborted || directEmitted) throw directErr;
          logger.warn(
            { err: directErr instanceof Error ? directErr.message : 'unknown' },
            'Direct LLM fast-path failed; falling back to AI service',
          );
        }
      }

      // Inform UI immediately if Python AI service takes >1.8s (e.g. Render free-tier cold start)
      const wakeTimer = setTimeout(() => {
        if (!res.writableEnded && !persistedFinal) {
          writeSse(res, 'status', {
            message: 'Waking up AI engine (Render free tier cold start can take ~25–50s on first message)…',
          });
        }
      }, 1800);

      let upstream: globalThis.Response;
      try {
        upstream = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/chat/stream`, {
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
            imageDataUrl: parsed.data.imageDataUrl,
            requestId: String(req.id ?? ''),
          }),
          signal: AbortSignal.any([abortController.signal, AbortSignal.timeout(65_000)]),
        });
      } finally {
        clearTimeout(wakeTimer);
      }

      if (!upstream.ok || !upstream.body) {
        const errBody = await upstream.text().catch(() => '');
        let detail = errBody.replace(/\s+/g, ' ').slice(0, 180);
        try {
          const parsedErr = JSON.parse(errBody) as { detail?: string };
          if (parsedErr.detail) detail = parsedErr.detail;
        } catch {
          // keep raw snippet
        }
        throw new Error(`AI service HTTP ${upstream.status}${detail ? `: ${detail}` : ''}`);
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

            await persistCompletedMessage(finalContent, {
              rewrittenQuery: typeof payload.rewrittenQuery === 'string' ? payload.rewrittenQuery : null,
              provider: typeof payload.provider === 'string' ? payload.provider : null,
              model: typeof payload.model === 'string' ? payload.model : null,
              inputTokens: usage.inputTokens ?? 0,
              outputTokens: usage.outputTokens ?? 0,
              totalTokens: usage.totalTokens ?? 0,
              latencyMs: typeof payload.latencyMs === 'number' ? payload.latencyMs : null,
              firstTokenMs: typeof payload.firstTokenMs === 'number' ? payload.firstTokenMs : null,
              evidenceStatus: typeof payload.evidenceStatus === 'string' ? payload.evidenceStatus : null,
              updatedSummary: typeof payload.updatedSummary === 'string' ? payload.updatedSummary : null,
              safeCitations,
            });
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
          data: { status: clientClosed ? 'CANCELLED' : 'FAILED', content: partialText || 'Stream ended before completion.' },
        });
        if (!clientClosed) {
          writeSse(res, 'error', {
            code: 'STREAM_INCOMPLETE',
            message: 'AI stream ended before completing. Please retry.',
          });
        }
      }
    } catch (err) {
      if (clientClosed) {
        await prisma.message.update({
          where: { id: assistantMsg.id },
          data: { status: 'CANCELLED' },
        });
      } else {
        logger.error({ err: err instanceof Error ? err.message : 'unknown', convId: conv.id }, 'SSE stream failed');
        // Emergency failover: if Python AI service is down/timed out AND backend has LLM keys, stream directly!
        if (!useDirectFastPath && !hasScreenshot && !persistedFinal && parsed.data.allowGeneralKnowledge !== false && hasDirectLlmConfigured()) {
          try {
            const directRes = await streamDirectLlm({
              history: priorMessages.map((m) => ({
                role: m.role as 'USER' | 'ASSISTANT' | 'SYSTEM' | 'TOOL',
                content: m.content,
              })),
              query: parsed.data.content,
              preferredProvider: parsed.data.provider,
              voiceMode: parsed.data.voiceMode,
              signal: abortController.signal,
              onDelta: (delta) => {
                writeSse(res, 'token', { conversationId: conv.id, messageId: assistantMsg.id, delta });
              },
            });
            await persistCompletedMessage(directRes.content, {
              provider: directRes.provider,
              model: directRes.model,
              inputTokens: directRes.inputTokens,
              outputTokens: directRes.outputTokens,
              totalTokens: directRes.totalTokens,
              latencyMs: directRes.latencyMs,
              firstTokenMs: directRes.firstTokenMs,
              evidenceStatus: 'direct_failover',
            });
            writeSse(res, 'message_completed', {
              conversationId: conv.id,
              messageId: assistantMsg.id,
              content: directRes.content,
              citations: [],
              evidenceStatus: 'direct_failover',
              provider: directRes.provider,
              model: directRes.model,
              usage: {
                inputTokens: directRes.inputTokens,
                outputTokens: directRes.outputTokens,
                totalTokens: directRes.totalTokens,
              },
              latencyMs: directRes.latencyMs,
              firstTokenMs: directRes.firstTokenMs,
            });
            return;
          } catch (fallbackErr) {
            logger.warn(
              { err: fallbackErr instanceof Error ? fallbackErr.message : 'unknown' },
              'Direct LLM failover also failed',
            );
          }
        }
        const reason = err instanceof Error ? err.message.replace(/\s+/g, ' ').slice(0, 220) : 'unknown error';
        await prisma.message.update({
          where: { id: assistantMsg.id },
          data: { status: 'FAILED', content: `Streaming error: ${reason}` },
        });
        writeSse(res, 'error', {
          code: 'STREAM_FAILED',
          message: `Stream error — ${reason}`,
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
