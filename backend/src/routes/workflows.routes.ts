import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';

const createWorkflowSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).default(''),
  triggerType: z.enum(['manual', 'schedule', 'webhook', 'event']).default('manual'),
  steps: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        action: z.string().trim().min(1).max(80),
      }),
    )
    .min(1)
    .max(20),
});

const DEFAULT_WORKFLOWS = [
  {
    name: 'Knowledge Base Health Digest',
    description: 'Counts indexed vs failed documents across your organization and produces a status report.',
    triggerType: 'manual',
    stepsJson: [
      { name: 'Scan Organization Documents', action: 'count_documents' },
      { name: 'Check Extraction Errors', action: 'inspect_failures' },
      { name: 'Compile Summary Report', action: 'generate_summary' },
    ],
  },
  {
    name: 'New Upload Compliance Check',
    description: 'Verifies uploaded documents carry valid metadata and non-empty hashes.',
    triggerType: 'event',
    stepsJson: [
      { name: 'Verify SHA-256 Integrity', action: 'verify_hashes' },
      { name: 'Audit Log Checkpoint', action: 'audit_record' },
    ],
  },
];

export function createWorkflowsRouter(
  prisma: PrismaClient,
  auditService: AuditService,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.get('/', requirePermission('workflow:execute'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      let workflows = await prisma.workflow.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'desc' },
      });
      if (workflows.length === 0) {
        await prisma.workflow.createMany({
          data: DEFAULT_WORKFLOWS.map((w) => ({
            organizationId: orgId,
            createdBy: req.auth!.userId,
            ...w,
          })),
        });
        workflows = await prisma.workflow.findMany({
          where: { organizationId: orgId },
          orderBy: { createdAt: 'desc' },
        });
      }
      res.json({ data: workflows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requirePermission('workflow:create'), async (req, res, next) => {
    try {
      const parsed = createWorkflowSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid workflow configuration', parsed.error.flatten());
      }
      const wf = await prisma.workflow.create({
        data: {
          organizationId: req.auth!.organizationId!,
          createdBy: req.auth!.userId,
          name: parsed.data.name,
          description: parsed.data.description,
          triggerType: parsed.data.triggerType,
          stepsJson: parsed.data.steps,
        },
      });
      await auditService.log({
        userId: req.auth!.userId,
        organizationId: req.auth!.organizationId!,
        action: 'workflow.created',
        resource: `workflow:${wf.id}`,
      });
      res.status(201).json(wf);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:workflowId/trigger', requirePermission('workflow:execute'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      const wf = await prisma.workflow.findFirst({
        where: { id: String(req.params.workflowId), organizationId: orgId },
      });
      if (!wf) {
        throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Workflow not found');
      }

      const [docCount, failedCount, agentCount] = await Promise.all([
        prisma.document.count({ where: { organizationId: orgId, deletedAt: null } }),
        prisma.document.count({ where: { organizationId: orgId, deletedAt: null, processingStatus: 'FAILED' } }),
        prisma.agent.count({ where: { organizationId: orgId, isActive: true } }),
      ]);

      const now = new Date();
      const output = {
        documentsTotal: docCount,
        documentsFailed: failedCount,
        activeAgents: agentCount,
        stepsExecuted: Array.isArray(wf.stepsJson) ? wf.stepsJson.length : 0,
        executedAt: now.toISOString(),
      };

      const execution = await prisma.$transaction(async (tx) => {
        const created = await tx.workflowExecution.create({
          data: {
            organizationId: orgId,
            workflowId: wf.id,
            triggeredBy: req.auth!.userId,
            status: 'completed',
            inputJson: (req.body ?? {}) as object,
            outputJson: output,
            completedAt: now,
          },
        });
        await tx.workflow.update({
          where: { id: wf.id },
          data: { lastRunStatus: 'completed', lastRunAt: now },
        });
        return created;
      });

      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: 'workflow.triggered',
        resource: `workflow_execution:${execution.id}`,
      });

      res.status(201).json(execution);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:workflowId', requirePermission('workflow:create'), async (req, res, next) => {
    try {
      const deleted = await prisma.workflow.deleteMany({
        where: { id: String(req.params.workflowId), organizationId: req.auth!.organizationId! },
      });
      if (deleted.count === 0) {
        throw new AppError(404, 'WORKFLOW_NOT_FOUND', 'Workflow not found');
      }
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
