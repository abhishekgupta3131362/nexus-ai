import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import type { Logger } from '../config/logger.js';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';

const createAgentSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).default(''),
  agentType: z.enum(['supervisor', 'research', 'document', 'data', 'analysis', 'workflow', 'custom']).default('custom'),
  systemPrompt: z.string().trim().min(5).max(4000),
  modelTier: z.enum(['fast', 'balanced', 'reasoning']).default('balanced'),
  allowedTools: z.array(z.string().max(64)).max(20).default(['document_search']),
  requireApprovalFor: z
    .array(z.enum(['external_action', 'delete_resource', 'high_impact', 'always']))
    .default(['external_action', 'delete_resource', 'high_impact']),
  configuration: z.record(z.string(), z.unknown()).default({}),
  status: z.enum(['ACTIVE', 'PAUSED']).default('ACTIVE'),
  maxSteps: z.coerce.number().int().min(1).max(25).default(10),
  maxTasks: z.coerce.number().int().min(1).max(12).default(8),
  timeoutSeconds: z.coerce.number().int().min(10).max(300).default(120),
});

const updateAgentSchema = createAgentSchema.partial();

const executeAgentSchema = z.object({
  goal: z.string().trim().min(2).max(4000),
  conversationId: z.string().uuid().optional(),
  useLiveRag: z.boolean().default(true),
});

const resumeLegacySchema = z.object({
  decision: z.enum(['approve', 'reject']),
  comment: z.string().trim().max(500).optional(),
});

const DEFAULT_AGENTS = [
  {
    name: 'NEXUS Supervisor',
    agentType: 'supervisor',
    description: 'Plans multi-step tasks, routes Research/Analysis/Execution/Reviewer nodes, and enforces HITL gates.',
    systemPrompt: 'You are NEXUS Supervisor. Decompose complex enterprise goals into verifiable steps with grounded evidence.',
    modelTier: 'reasoning',
    allowedTools: ['document_search', 'internal_analysis', 'safe_calculator'],
    requireApprovalFor: ['external_action', 'delete_resource', 'high_impact'],
    maxSteps: 12,
    maxTasks: 8,
  },
  {
    name: 'Research Specialist',
    agentType: 'research',
    description: 'Uses hybrid pgvector + FTS retrieval to gather page-cited evidence and spot information gaps.',
    systemPrompt: 'You are Research Specialist. Ground every claim in retrieved organizational documents with strict [n] citations.',
    modelTier: 'balanced',
    allowedTools: ['document_search'],
    requireApprovalFor: ['external_action', 'delete_resource', 'high_impact'],
    maxSteps: 8,
    maxTasks: 6,
  },
  {
    name: 'Security Policy Analyst',
    agentType: 'analysis',
    description: 'Compares policies, identifies risks, contradictions, and missing compliance evidence across documents.',
    systemPrompt: 'You are Security Policy Analyst. Distinguish verified document facts from assumptions and highlight gaps.',
    modelTier: 'reasoning',
    allowedTools: ['document_search', 'internal_analysis'],
    requireApprovalFor: ['external_action', 'delete_resource', 'high_impact'],
    maxSteps: 10,
    maxTasks: 8,
  },
  {
    name: 'Data & Ops Agent',
    agentType: 'data',
    description: 'Performs safe AST arithmetic checks and flags high-impact operational requests for human approval.',
    systemPrompt: 'You are Data & Ops Agent. Verify calculations via safe internal tools and never bypass approval gates.',
    modelTier: 'balanced',
    allowedTools: ['safe_calculator', 'document_search'],
    requireApprovalFor: ['external_action', 'delete_resource', 'high_impact'],
    maxSteps: 8,
    maxTasks: 6,
  },
];

const executeLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many agent executions. Please wait a moment.' } },
});

export async function callAiServiceResume(
  execution: { id: string; organizationId: string; checkpointThreadId: string | null },
  decision: 'approve' | 'reject',
  approverUserId: string,
  comment?: string,
  logger?: Logger,
): Promise<Record<string, unknown>> {
  const env = getEnv();
  const threadId = execution.checkpointThreadId ?? `exec:${execution.id}`;
  const resp = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/agents/v2/resume`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(env.INTERNAL_SERVICE_SECRET ? { 'X-Internal-Secret': env.INTERNAL_SERVICE_SECRET } : {}),
    },
    body: JSON.stringify({
      executionId: execution.id,
      organizationId: execution.organizationId,
      checkpointThreadId: threadId,
      decision,
      approverUserId,
      comment: comment ?? '',
      runSync: true,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    logger?.warn({ status: resp.status, executionId: execution.id }, 'AI service resume failed');
    throw new AppError(502, 'AI_RESUME_FAILED', `AI Service resume failed (${resp.status}): ${errText.slice(0, 200)}`);
  }
  return (await resp.json()) as Record<string, unknown>;
}

export function createAgentsRouter(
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
      let agents = await prisma.agent.findMany({
        where: { organizationId: orgId, isActive: true },
        include: { _count: { select: { executions: true } } },
        orderBy: { createdAt: 'asc' },
      });

      if (agents.length === 0) {
        await prisma.agent.createMany({
          data: DEFAULT_AGENTS.map((a) => ({
            organizationId: orgId,
            createdBy: req.auth!.userId,
            ...a,
          })),
        });
        agents = await prisma.agent.findMany({
          where: { organizationId: orgId, isActive: true },
          include: { _count: { select: { executions: true } } },
          orderBy: { createdAt: 'asc' },
        });
      }

      res.json({ data: agents });
    } catch (err) {
      next(err);
    }
  });

  // Backward-compatible route kept ahead of /:agentId
  router.get('/executions', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const runs = await prisma.agentExecution.findMany({
        where: { organizationId: req.auth!.organizationId! },
        include: {
          agent: { select: { name: true, agentType: true } },
          tasks: { orderBy: { createdAt: 'asc' } },
          approvals: { orderBy: { createdAt: 'desc' } },
        },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      res.json({ data: runs });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:agentId', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const agentId = String(req.params.agentId);
      const agent = await prisma.agent.findFirst({
        where: { id: agentId, organizationId: req.auth!.organizationId!, isActive: true },
        include: {
          _count: { select: { executions: true } },
          executions: { orderBy: { createdAt: 'desc' }, take: 10 },
        },
      });
      if (!agent) {
        throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
      }
      res.json(agent);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requirePermission('agent:create'), async (req, res, next) => {
    try {
      const parsed = createAgentSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid agent configuration', parsed.error.flatten());
      }
      const agent = await prisma.agent.create({
        data: {
          organizationId: req.auth!.organizationId!,
          createdBy: req.auth!.userId,
          ...parsed.data,
          configuration: parsed.data.configuration as object,
        },
      });
      await auditService.log({
        userId: req.auth!.userId,
        organizationId: req.auth!.organizationId!,
        action: 'agent.created',
        resource: `agent:${agent.id}`,
      });
      res.status(201).json(agent);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:agentId', requirePermission('agent:create'), async (req, res, next) => {
    try {
      const parsed = updateAgentSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid agent update payload', parsed.error.flatten());
      }
      const agentId = String(req.params.agentId);
      const existing = await prisma.agent.findFirst({
        where: { id: agentId, organizationId: req.auth!.organizationId!, isActive: true },
      });
      if (!existing) {
        throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
      }
      const updated = await prisma.agent.update({
        where: { id: existing.id },
        data: {
          ...parsed.data,
          ...(parsed.data.configuration !== undefined ? { configuration: parsed.data.configuration as object } : {}),
        },
      });
      await auditService.log({
        userId: req.auth!.userId,
        organizationId: req.auth!.organizationId!,
        action: 'agent.updated',
        resource: `agent:${existing.id}`,
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:agentId', requirePermission('agent:create'), async (req, res, next) => {
    try {
      const agentId = String(req.params.agentId);
      const deleted = await prisma.agent.updateMany({
        where: { id: agentId, organizationId: req.auth!.organizationId!, isActive: true },
        data: { isActive: false, status: 'ARCHIVED' },
      });
      if (deleted.count === 0) {
        throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
      }
      await auditService.log({
        userId: req.auth!.userId,
        organizationId: req.auth!.organizationId!,
        action: 'agent.deleted',
        resource: `agent:${agentId}`,
      });
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:agentId/execute', executeLimiter, requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const parsed = executeAgentSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid goal payload', parsed.error.flatten());
      }
      const orgId = req.auth!.organizationId!;
      const agentId = String(req.params.agentId);
      const agent = await prisma.agent.findFirst({
        where: { id: agentId, organizationId: orgId, isActive: true },
      });
      if (!agent) {
        throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
      }
      if (agent.status !== 'ACTIVE') {
        throw new AppError(409, 'AGENT_INACTIVE', 'This agent is currently paused.');
      }

      const executionId = crypto.randomUUID();
      const checkpointThreadId = `exec:${executionId}`;

      const execution = await prisma.agentExecution.create({
        data: {
          id: executionId,
          organizationId: orgId,
          agentId: agent.id,
          userId: req.auth!.userId,
          conversationId: parsed.data.conversationId ?? null,
          goal: parsed.data.goal,
          status: 'queued',
          currentStep: 'queued',
          checkpointThreadId,
        },
        include: { agent: { select: { name: true, agentType: true } } },
      });

      const env = getEnv();
      try {
        const resp = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/internal/v1/agents/v2/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(env.INTERNAL_SERVICE_SECRET ? { 'X-Internal-Secret': env.INTERNAL_SERVICE_SECRET } : {}),
          },
          body: JSON.stringify({
            executionId,
            organizationId: orgId,
            agentId: agent.id,
            userId: req.auth!.userId,
            conversationId: parsed.data.conversationId ?? null,
            checkpointThreadId,
            agentName: agent.name,
            agentType: agent.agentType,
            systemPrompt: agent.systemPrompt,
            allowedTools: agent.allowedTools,
            requireApprovalFor: agent.requireApprovalFor,
            goal: parsed.data.goal,
            maxSteps: agent.maxSteps,
            maxTasks: agent.maxTasks,
            timeoutSeconds: agent.timeoutSeconds,
            useLiveRag: parsed.data.useLiveRag,
            runSync: false,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!resp.ok) {
          throw new Error(`AI service returned ${resp.status}`);
        }
      } catch (err) {
        await prisma.agentExecution.update({
          where: { id: executionId },
          data: {
            status: 'failed',
            errorMessage: 'Python AI Service (LangGraph) is unavailable.',
            completedAt: new Date(),
          },
        });
        logger.warn({ err: err instanceof Error ? err.message : 'unknown', orgId, agentId }, 'AI service unreachable');
        throw new AppError(
          503,
          'AI_SERVICE_UNAVAILABLE',
          'Python AI Service (LangGraph) is currently unavailable. Please ensure ai-service is running on port 8000.',
        );
      }

      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: 'agent.execution_started',
        resource: `agent_execution:${execution.id}`,
      });

      res.status(202).json(execution);
    } catch (err) {
      next(err);
    }
  });

  // Backward-compatible resume endpoint (now delegates to strict agent:approve RBAC + durable LangGraph resume)
  router.post('/executions/:executionId/resume', requirePermission('agent:approve'), async (req, res, next) => {
    try {
      const parsed = resumeLegacySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid resume decision', parsed.error.flatten());
      }
      const orgId = req.auth!.organizationId!;
      const executionId = String(req.params.executionId);
      const exec = await prisma.agentExecution.findFirst({
        where: { id: executionId, organizationId: orgId },
      });
      if (!exec) {
        throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Agent execution not found');
      }
      if (exec.status !== 'awaiting_approval') {
        throw new AppError(409, 'NOT_AWAITING_APPROVAL', 'Execution is not paused for approval');
      }

      // Resolve any linked pending approval row atomically
      await prisma.agentApproval.updateMany({
        where: { executionId: exec.id, organizationId: orgId, status: 'PENDING' },
        data: {
          status: parsed.data.decision === 'approve' ? 'APPROVED' : 'REJECTED',
          approvedBy: req.auth!.userId,
          ...(parsed.data.decision === 'reject' ? { rejectionReason: parsed.data.comment ?? 'Rejected by reviewer' } : {}),
          resolvedAt: new Date(),
        },
      });

      await callAiServiceResume(exec, parsed.data.decision, req.auth!.userId, parsed.data.comment, logger);

      const refreshed = await prisma.agentExecution.findFirst({
        where: { id: exec.id, organizationId: orgId },
        include: {
          agent: { select: { name: true, agentType: true } },
          tasks: { orderBy: { createdAt: 'asc' } },
          approvals: { orderBy: { createdAt: 'desc' } },
        },
      });

      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: `agent.hitl_${parsed.data.decision}`,
        resource: `agent_execution:${exec.id}`,
      });

      res.json(refreshed);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
