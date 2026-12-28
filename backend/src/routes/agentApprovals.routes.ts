import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Logger } from '../config/logger.js';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';
import { callAiServiceResume } from './agents.routes.js';

const decisionSchema = z.object({
  comment: z.string().trim().max(500).optional(),
  reason: z.string().trim().max(500).optional(),
});

export function createAgentApprovalsRouter(
  prisma: PrismaClient,
  auditService: AuditService,
  logger: Logger,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.get('/', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      const now = new Date();

      // Auto-expire overdue pending approvals before listing
      await prisma.agentApproval.updateMany({
        where: { organizationId: orgId, status: 'PENDING', expiresAt: { lt: now } },
        data: { status: 'EXPIRED', rejectionReason: 'Approval request expired automatically.', resolvedAt: now },
      });

      const statusFilter =
        typeof req.query.status === 'string' && req.query.status.trim()
          ? req.query.status.trim().toUpperCase()
          : undefined;

      const approvals = await prisma.agentApproval.findMany({
        where: {
          organizationId: orgId,
          ...(statusFilter ? { status: statusFilter } : {}),
        },
        include: {
          execution: {
            select: {
              id: true,
              goal: true,
              status: true,
              agent: { select: { name: true, agentType: true } },
            },
          },
          task: { select: { taskKey: true, taskDescription: true, taskType: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });

      res.json({ data: approvals });
    } catch (err) {
      next(err);
    }
  });

  async function resolveApproval(
    decision: 'approve' | 'reject',
    req: Parameters<RequestHandler>[0],
    res: Parameters<RequestHandler>[1],
    next: Parameters<RequestHandler>[2],
  ): Promise<void> {
    try {
      const parsed = decisionSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid approval decision payload', parsed.error.flatten());
      }
      const orgId = req.auth!.organizationId!;
      const approvalId = String(req.params.approvalId);
      const comment = parsed.data.comment ?? parsed.data.reason ?? '';

      const approval = await prisma.agentApproval.findFirst({
        where: { id: approvalId, organizationId: orgId },
        include: { execution: true },
      });
      if (!approval) {
        throw new AppError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found');
      }
      if (approval.status !== 'PENDING') {
        throw new AppError(409, 'APPROVAL_ALREADY_RESOLVED', `Approval is already '${approval.status}'`);
      }
      if (approval.expiresAt && approval.expiresAt < new Date()) {
        await prisma.agentApproval.update({
          where: { id: approval.id },
          data: { status: 'EXPIRED', rejectionReason: 'Approval expired before decision.', resolvedAt: new Date() },
        });
        throw new AppError(410, 'APPROVAL_EXPIRED', 'Approval request has expired.');
      }

      // Atomic conditional update to prevent double-approval races
      const updatedCount = await prisma.agentApproval.updateMany({
        where: { id: approval.id, organizationId: orgId, status: 'PENDING' },
        data: {
          status: decision === 'approve' ? 'APPROVED' : 'REJECTED',
          approvedBy: req.auth!.userId,
          ...(decision === 'reject' ? { rejectionReason: comment || 'Rejected by reviewer' } : {}),
          resolvedAt: new Date(),
        },
      });
      if (updatedCount.count === 0) {
        throw new AppError(409, 'APPROVAL_CONFLICT', 'Approval was already resolved concurrently.');
      }

      await callAiServiceResume(approval.execution, decision, req.auth!.userId, comment, logger);

      const refreshed = await prisma.agentApproval.findFirst({
        where: { id: approval.id, organizationId: orgId },
        include: {
          execution: {
            include: {
              agent: { select: { name: true, agentType: true } },
              tasks: { orderBy: { createdAt: 'asc' } },
              events: { orderBy: { sequenceNumber: 'asc' } },
            },
          },
        },
      });

      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: `agent.approval_${decision}d`,
        resource: `agent_approval:${approval.id}`,
      });

      res.json(refreshed);
    } catch (err) {
      next(err);
    }
  }

  router.post('/:approvalId/approve', requirePermission('agent:approve'), (req, res, next) => {
    void resolveApproval('approve', req, res, next);
  });

  router.post('/:approvalId/reject', requirePermission('agent:approve'), (req, res, next) => {
    void resolveApproval('reject', req, res, next);
  });

  return router;
}
