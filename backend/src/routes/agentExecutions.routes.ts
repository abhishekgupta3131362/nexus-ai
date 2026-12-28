import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler, type Response } from 'express';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';

const TERMINAL_STATUSES = new Set(['completed', 'rejected', 'failed', 'cancelled']);

function writeSse(res: Response, event: string, data: unknown): void {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

export function createAgentExecutionsRouter(
  prisma: PrismaClient,
  auditService: AuditService,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.get('/', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
      const statusFilter = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : undefined;
      const agentId = typeof req.query.agentId === 'string' && req.query.agentId.trim() ? req.query.agentId.trim() : undefined;

      const where = {
        organizationId: orgId,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(agentId ? { agentId } : {}),
      };

      const [total, items] = await Promise.all([
        prisma.agentExecution.count({ where }),
        prisma.agentExecution.findMany({
          where,
          include: {
            agent: { select: { name: true, agentType: true } },
            tasks: { orderBy: { createdAt: 'asc' } },
            approvals: { orderBy: { createdAt: 'desc' } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]);

      res.json({
        data: items,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:executionId', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const executionId = String(req.params.executionId);
      const exec = await prisma.agentExecution.findFirst({
        where: { id: executionId, organizationId: req.auth!.organizationId! },
        include: {
          agent: { select: { id: true, name: true, agentType: true, modelTier: true } },
          tasks: { orderBy: { createdAt: 'asc' } },
          events: { orderBy: { sequenceNumber: 'asc' } },
          approvals: { orderBy: { createdAt: 'desc' } },
        },
      });
      if (!exec) {
        throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Agent execution not found');
      }
      res.json(exec);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:executionId/tasks', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const executionId = String(req.params.executionId);
      const exec = await prisma.agentExecution.findFirst({
        where: { id: executionId, organizationId: req.auth!.organizationId! },
        select: { id: true },
      });
      if (!exec) {
        throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Agent execution not found');
      }
      const tasks = await prisma.agentTask.findMany({
        where: { executionId, organizationId: req.auth!.organizationId! },
        orderBy: { createdAt: 'asc' },
      });
      res.json({ data: tasks });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:executionId/events', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const executionId = String(req.params.executionId);
      const exec = await prisma.agentExecution.findFirst({
        where: { id: executionId, organizationId: req.auth!.organizationId! },
        select: { id: true },
      });
      if (!exec) {
        throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Agent execution not found');
      }
      const events = await prisma.agentExecutionEvent.findMany({
        where: { executionId, organizationId: req.auth!.organizationId! },
        orderBy: { sequenceNumber: 'asc' },
      });
      res.json({ data: events });
    } catch (err) {
      next(err);
    }
  });

  // Real-time SSE progress stream (polls DB events efficiently without exposing hidden chain-of-thought)
  router.get('/:executionId/stream', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const executionId = String(req.params.executionId);
      const orgId = req.auth!.organizationId!;
      const initial = await prisma.agentExecution.findFirst({
        where: { id: executionId, organizationId: orgId },
        select: { id: true, status: true },
      });
      if (!initial) {
        throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Agent execution not found');
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      let lastSeq = 0;
      let closed = false;
      const maxDurationTimer = setTimeout(() => {
        if (!closed) {
          closed = true;
          writeSse(res, 'done', { executionId, reason: 'stream_timeout' });
          res.end();
        }
      }, 150_000);

      req.on('close', () => {
        closed = true;
        clearTimeout(maxDurationTimer);
      });

      const poll = async (): Promise<void> => {
        if (closed || res.writableEnded) return;
        try {
          const events = await prisma.agentExecutionEvent.findMany({
            where: {
              executionId,
              organizationId: orgId,
              sequenceNumber: { gt: lastSeq },
            },
            orderBy: { sequenceNumber: 'asc' },
          });
          for (const ev of events) {
            lastSeq = Math.max(lastSeq, ev.sequenceNumber);
            writeSse(res, 'agent_event', {
              id: ev.id,
              sequenceNumber: ev.sequenceNumber,
              eventType: ev.eventType,
              nodeName: ev.nodeName,
              message: ev.message,
              eventData: ev.eventData,
              createdAt: ev.createdAt,
            });
          }

          const current = await prisma.agentExecution.findFirst({
            where: { id: executionId, organizationId: orgId },
            select: {
              id: true,
              status: true,
              currentStep: true,
              stepsUsed: true,
              finalOutput: true,
              errorMessage: true,
            },
          });

          if (current) {
            writeSse(res, 'status', current);
            if (TERMINAL_STATUSES.has(current.status) || current.status === 'awaiting_approval') {
              closed = true;
              clearTimeout(maxDurationTimer);
              writeSse(res, 'done', { executionId, status: current.status });
              res.end();
              return;
            }
          }
        } catch {
          closed = true;
          clearTimeout(maxDurationTimer);
          writeSse(res, 'error', { message: 'Stream interrupted' });
          res.end();
          return;
        }
        if (!closed) {
          setTimeout(() => void poll(), 700);
        }
      };

      void poll();
    } catch (err) {
      next(err);
    }
  });

  router.post('/:executionId/cancel', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const executionId = String(req.params.executionId);
      const orgId = req.auth!.organizationId!;
      const exec = await prisma.agentExecution.findFirst({
        where: { id: executionId, organizationId: orgId },
      });
      if (!exec) {
        throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Agent execution not found');
      }
      if (TERMINAL_STATUSES.has(exec.status)) {
        throw new AppError(409, 'ALREADY_TERMINAL', `Execution already finished with status '${exec.status}'`);
      }

      const updated = await prisma.agentExecution.update({
        where: { id: exec.id },
        data: {
          cancelRequested: true,
          status: 'cancelled',
          currentStep: 'cancelled',
          completedAt: new Date(),
        },
      });

      await prisma.agentApproval.updateMany({
        where: { executionId: exec.id, organizationId: orgId, status: 'PENDING' },
        data: { status: 'EXPIRED', rejectionReason: 'Execution cancelled by user', resolvedAt: new Date() },
      });

      await prisma.agentExecutionEvent.create({
        data: {
          executionId: exec.id,
          organizationId: orgId,
          sequenceNumber: 9999,
          eventType: 'execution_cancelled',
          nodeName: 'api',
          message: 'Execution cancelled by authenticated user.',
          eventData: { userId: req.auth!.userId },
        },
      });

      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: 'agent.execution_cancelled',
        resource: `agent_execution:${exec.id}`,
      });

      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
