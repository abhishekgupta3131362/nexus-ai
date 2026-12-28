import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLogger } from '../config/logger.js';
import { resetEnvCacheForTest } from '../config/env.js';
import { createTestPrismaHarness, TestEmailCapture } from './testPrismaHarness.js';

describe('Phase 7 Autonomous Agent APIs, RBAC & Tenant Isolation', () => {
  let app: ReturnType<typeof createApp>;
  let raw: ReturnType<typeof createTestPrismaHarness>['raw'];
  let emailCapture: TestEmailCapture;

  const registerAndLogin = async (email: string, name: string) => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name,
      email,
      password: 'StrongPassword123!',
    });
    expect(reg.status).toBe(201);
    const verifyToken = emailCapture.verificationTokens.get(email.toLowerCase())!;
    await request(app).post('/api/v1/auth/verify-email').send({ token: verifyToken });
    const login = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'StrongPassword123!',
    });
    expect(login.status).toBe(200);
    return {
      token: login.body.accessToken as string,
      orgId: reg.body.organization.id as string,
      userId: reg.body.user.id as string,
    };
  };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
    process.env.REDIS_URL = 'redis://localhost:6379/0';
    process.env.JWT_SECRET = 'test_jwt_secret_at_least_32_characters_long';
    process.env.CSRF_ENABLED = 'false';
    resetEnvCacheForTest();

    const harness = createTestPrismaHarness();
    raw = harness.raw;
    emailCapture = new TestEmailCapture();
    app = createApp({
      logger: createLogger('silent'),
      healthDeps: {
        db: { checkHealth: async () => ({ status: 'up', latencyMs: 1, pgvector: true }) },
        redis: { checkHealth: async () => ({ status: 'up', latencyMs: 1 }) },
        checkAiService: async () => ({ status: 'up', latencyMs: 1 }),
      },
      prisma: harness.prisma,
      emailProvider: emailCapture,
    });
  });

  it('rejects unauthenticated access to agents, executions, and approvals', async () => {
    expect((await request(app).get('/api/v1/agents')).status).toBe(401);
    expect((await request(app).get('/api/v1/agent-executions')).status).toBe(401);
    expect((await request(app).get('/api/v1/agent-approvals')).status).toBe(401);
  });

  it('supports agent CRUD and prevents cross-tenant access to executions and approvals', async () => {
    const ownerA = await registerAndLogin('owner-a@nexus.test', 'Owner A');
    const ownerB = await registerAndLogin('owner-b@nexus.test', 'Owner B');

    const created = await request(app)
      .post('/api/v1/agents')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId)
      .send({
        name: 'Security Auditor',
        description: 'Checks policies',
        agentType: 'analysis',
        systemPrompt: 'Analyze organizational security policies rigorously.',
        maxSteps: 10,
        maxTasks: 6,
      });
    expect(created.status).toBe(201);
    const agentId = created.body.id as string;

    // Seed an execution & pending approval in Org A
    const execId = crypto.randomUUID();
    raw.agentExecutions.push({
      id: execId,
      organizationId: ownerA.orgId,
      agentId,
      userId: ownerA.userId,
      goal: 'Delete all test records',
      status: 'awaiting_approval',
      planJson: [],
      stepsUsed: 2,
      cancelRequested: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const approvalId = crypto.randomUUID();
    raw.agentApprovals.push({
      id: approvalId,
      executionId: execId,
      organizationId: ownerA.orgId,
      operationName: 'delete_resource',
      riskTier: 'critical',
      status: 'PENDING',
      approvalReason: 'Destructive action',
      createdAt: new Date(),
    });

    // Org B cannot read, cancel, or approve Org A's execution/approval
    const crossRead = await request(app)
      .get(`/api/v1/agent-executions/${execId}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .set('X-Organization-Id', ownerB.orgId);
    expect(crossRead.status).toBe(404);

    const crossCancel = await request(app)
      .post(`/api/v1/agent-executions/${execId}/cancel`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .set('X-Organization-Id', ownerB.orgId);
    expect(crossCancel.status).toBe(404);

    const crossApprove = await request(app)
      .post(`/api/v1/agent-approvals/${approvalId}/approve`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .set('X-Organization-Id', ownerB.orgId);
    expect(crossApprove.status).toBe(404);

    // Owner A can update and cancel cleanly
    const patch = await request(app)
      .patch(`/api/v1/agents/${agentId}`)
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId)
      .send({ maxTasks: 9 });
    expect(patch.status).toBe(200);
    expect(patch.body.maxTasks).toBe(9);

    const cancel = await request(app)
      .post(`/api/v1/agent-executions/${execId}/cancel`)
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId);
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');
    expect(raw.agentApprovals[0].status).toBe('EXPIRED');
  });

  it('enforces agent:approve RBAC so MEMBER cannot approve high-risk actions', async () => {
    const owner = await registerAndLogin('owner-rbac@nexus.test', 'Owner RBAC');
    const member = await registerAndLogin('member-rbac@nexus.test', 'Member RBAC');

    // Add member as MEMBER in owner's org
    const memberRole = raw.roles.find((r) => r.name === 'MEMBER')!;
    raw.members.push({
      id: crypto.randomUUID(),
      userId: member.userId,
      organizationId: owner.orgId,
      roleId: memberRole.id,
      joinedAt: new Date(),
    });

    const approvalId = crypto.randomUUID();
    const execId = crypto.randomUUID();
    raw.agentExecutions.push({
      id: execId,
      organizationId: owner.orgId,
      agentId: crypto.randomUUID(),
      userId: member.userId,
      goal: 'Send external email',
      status: 'awaiting_approval',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    raw.agentApprovals.push({
      id: approvalId,
      executionId: execId,
      organizationId: owner.orgId,
      operationName: 'external_email_dispatch',
      riskTier: 'high',
      status: 'PENDING',
      approvalReason: 'External communication',
      createdAt: new Date(),
    });

    const forbidden = await request(app)
      .post(`/api/v1/agent-approvals/${approvalId}/approve`)
      .set('Authorization', `Bearer ${member.token}`)
      .set('X-Organization-Id', owner.orgId);
    expect(forbidden.status).toBe(403);
  });
});
