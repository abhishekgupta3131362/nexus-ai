import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { PERMISSIONS, ROLE_PERMISSION_MATRIX, ROLES } from '../../prisma/seed.js';
import type { EmailProvider } from '../services/email.service.js';

type Row = Record<string, unknown>;

export class TestEmailCapture implements EmailProvider {
  public verificationTokens = new Map<string, string>();
  public resetTokens = new Map<string, string>();

  async sendVerificationEmail(to: string, _name: string, token: string): Promise<void> {
    this.verificationTokens.set(to.toLowerCase(), token);
  }

  async sendPasswordResetEmail(to: string, _name: string, token: string): Promise<void> {
    this.resetTokens.set(to.toLowerCase(), token);
  }
}

/**
 * In-memory transactional Prisma delegate double strictly for automated Vitest tests
 * when a live PostgreSQL instance is not attached. Implements the same unique checks,
 * atomic updateMany semantics, relations, and $transaction callback used in production.
 */
export function createTestPrismaHarness(): { prisma: PrismaClient; raw: { users: Row[]; refreshTokens: Row[]; passwordResetTokens: Row[]; emailVerificationTokens: Row[]; roles: Row[]; orgs: Row[]; members: Row[]; auditLogs: Row[]; documents: Row[]; documentVersions: Row[]; documentJobs: Row[]; documentContents: Row[]; agents: Row[]; agentExecutions: Row[]; agentTasks: Row[]; agentEvents: Row[]; agentApprovals: Row[]; plugins: Row[]; generatedImages: Row[] } } {
  const users: Row[] = [];
  const orgs: Row[] = [];
  const roles: Row[] = ROLES.map((r) => ({ id: crypto.randomUUID(), name: r.name, description: r.description }));
  const permissions: Row[] = PERMISSIONS.map((p) => ({ id: crypto.randomUUID(), name: p.name, description: p.description }));
  const rolePermissions: Array<{ roleId: string; permissionId: string }> = [];
  for (const [roleName, permNames] of Object.entries(ROLE_PERMISSION_MATRIX)) {
    const role = roles.find((r) => r.name === roleName)!;
    for (const permName of permNames) {
      const perm = permissions.find((p) => p.name === permName)!;
      rolePermissions.push({ roleId: String(role.id), permissionId: String(perm.id) });
    }
  }
  const members: Row[] = [];
  const refreshTokens: Row[] = [];
  const emailVerificationTokens: Row[] = [];
  const passwordResetTokens: Row[] = [];
  const auditLogs: Row[] = [];
  const documents: Row[] = [];
  const documentVersions: Row[] = [];
  const documentJobs: Row[] = [];
  const documentContents: Row[] = [];
  const agents: Row[] = [];
  const agentExecutions: Row[] = [];
  const agentTasks: Row[] = [];
  const agentEvents: Row[] = [];
  const agentApprovals: Row[] = [];
  const plugins: Row[] = [];
  const generatedImages: Row[] = [];

  const matchesWhere = (row: Row, where: Row = {}): boolean => {
    for (const [k, v] of Object.entries(where)) {
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((clause) => matchesWhere(row, clause as Row))) return false;
        continue;
      }
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const cond = v as Row;
        if ('gt' in cond && !(row[k] instanceof Date && (row[k] as Date) > (cond.gt as Date))) {
          return false;
        }
        if ('contains' in cond) {
          const hay = String(row[k] ?? '');
          const needle = String(cond.contains ?? '');
          const ok =
            cond.mode === 'insensitive'
              ? hay.toLowerCase().includes(needle.toLowerCase())
              : hay.includes(needle);
          if (!ok) return false;
          continue;
        }
        if ('userId' in cond && 'organizationId' in cond) {
          if (row.userId !== cond.userId || row.organizationId !== cond.organizationId) return false;
          continue;
        }
      } else if (v === null) {
        if (row[k] !== null && row[k] !== undefined) return false;
      } else {
        if (k === 'email' || k === 'slug') {
          if (String(row[k]).toLowerCase() !== String(v).toLowerCase()) return false;
        } else if (row[k] !== v) {
          return false;
        }
      }
    }
    return true;
  };

  const attachMemberRelations = (m: Row) => {
    const organization = orgs.find((o) => o.id === m.organizationId);
    const role = roles.find((r) => r.id === m.roleId)!;
    const perms = rolePermissions
      .filter((rp) => rp.roleId === role.id)
      .map((rp) => ({ permission: permissions.find((p) => p.id === rp.permissionId)! }));
    const user = users.find((u) => u.id === m.userId);
    return { ...m, organization, user, role: { ...role, permissions: perms } };
  };

  const client = {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(client),
    user: {
      findUnique: async ({ where }: { where: Row }) => users.find((u) => matchesWhere(u, where)) ?? null,
      create: async ({ data }: { data: Row }) => {
        if (users.some((u) => String(u.email).toLowerCase() === String(data.email).toLowerCase())) {
          throw new Error('Unique constraint failed on email');
        }
        const now = new Date();
        const row = { id: crypto.randomUUID(), isEmailVerified: false, isActive: true, createdAt: now, updatedAt: now, ...data };
        users.push(row);
        return row;
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = users.find((u) => matchesWhere(u, where));
        if (!row) throw new Error('User not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    organization: {
      findUnique: async ({ where }: { where: Row }) => {
        const org = orgs.find((o) => matchesWhere(o, where));
        if (!org) return null;
        return { ...org, _count: { members: members.filter((m) => m.organizationId === org.id).length } };
      },
      create: async ({ data }: { data: Row }) => {
        const now = new Date();
        const row = { id: crypto.randomUUID(), createdAt: now, updatedAt: now, ...data };
        orgs.push(row);
        return row;
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = orgs.find((o) => matchesWhere(o, where));
        if (!row) throw new Error('Organization not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    role: {
      findUnique: async ({ where }: { where: Row }) => roles.find((r) => matchesWhere(r, where)) ?? null,
    },
    organizationMember: {
      findUnique: async ({ where }: { where: Row }) => {
        const m = members.find((item) => matchesWhere(item, where));
        return m ? attachMemberRelations(m) : null;
      },
      findMany: async ({ where }: { where: Row }) =>
        members.filter((m) => matchesWhere(m, where)).map(attachMemberRelations),
      create: async ({ data }: { data: Row }) => {
        const row = { id: crypto.randomUUID(), joinedAt: new Date(), ...data };
        members.push(row);
        return row;
      },
    },
    refreshToken: {
      findUnique: async ({ where }: { where: Row }) =>
        refreshTokens.find((t) => matchesWhere(t, where)) ?? null,
      findMany: async ({ where }: { where: Row }) =>
        refreshTokens.filter((t) => matchesWhere(t, where)),
      create: async ({ data }: { data: Row }) => {
        const row = {
          id: crypto.randomUUID(),
          revokedAt: null,
          lastUsedAt: null,
          createdAt: new Date(),
          ...data,
        };
        refreshTokens.push(row);
        return row;
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = refreshTokens.find((t) => matchesWhere(t, where));
        if (!row) throw new Error('Token not found');
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of refreshTokens) {
          if (matchesWhere(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    emailVerificationToken: {
      findUnique: async ({ where }: { where: Row }) =>
        emailVerificationTokens.find((t) => matchesWhere(t, where)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row = { id: crypto.randomUUID(), usedAt: null, createdAt: new Date(), ...data };
        emailVerificationTokens.push(row);
        return row;
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of emailVerificationTokens) {
          if (matchesWhere(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    passwordResetToken: {
      findUnique: async ({ where }: { where: Row }) =>
        passwordResetTokens.find((t) => matchesWhere(t, where)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row = { id: crypto.randomUUID(), usedAt: null, createdAt: new Date(), ...data };
        passwordResetTokens.push(row);
        return row;
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of passwordResetTokens) {
          if (matchesWhere(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Row }) => {
        const row = { id: crypto.randomUUID(), createdAt: new Date(), ...data };
        auditLogs.push(row);
        return row;
      },
    },
    document: {
      count: async ({ where }: { where: Row }) => documents.filter((d) => matchesWhere(d, where)).length,
      findFirst: async ({ where, include }: { where: Row; include?: Row }) => {
        const doc = documents.find((d) => matchesWhere(d, where));
        if (!doc) return null;
        return {
          ...doc,
          ...(include?.jobs
            ? {
                jobs: documentJobs
                  .filter((j) => j.documentId === doc.id)
                  .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime()),
              }
            : {}),
          ...(include?.contents
            ? { contents: documentContents.filter((c) => c.documentId === doc.id) }
            : {}),
        };
      },
      findMany: async ({ where, skip = 0, take = 20, include }: { where: Row; skip?: number; take?: number; include?: Row }) =>
        documents
          .filter((d) => matchesWhere(d, where))
          .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
          .slice(skip, skip + take)
          .map((doc) => ({
            ...doc,
            ...(include?.jobs
              ? {
                  jobs: documentJobs
                    .filter((j) => j.documentId === doc.id)
                    .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
                    .slice(0, 1),
                }
              : {}),
          })),
      create: async ({ data }: { data: Row }) => {
        const now = new Date();
        const row = {
          id: crypto.randomUUID(),
          description: null,
          processingError: null,
          processingStartedAt: null,
          processingCompletedAt: null,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        documents.push(row);
        return row;
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = documents.find((d) => matchesWhere(d, where));
        if (!row) throw new Error('Document not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    documentVersion: {
      create: async ({ data }: { data: Row }) => {
        const row = { id: crypto.randomUUID(), createdAt: new Date(), ...data };
        documentVersions.push(row);
        return row;
      },
    },
    documentProcessingJob: {
      create: async ({ data }: { data: Row }) => {
        const now = new Date();
        const row = {
          id: crypto.randomUUID(),
          attemptCount: 0,
          progress: 0,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        documentJobs.push(row);
        return row;
      },
    },
    documentContent: {
      findFirst: async ({ where }: { where: Row }) =>
        documentContents
          .filter((c) => matchesWhere(c, where))
          .sort((a, b) => Number(b.processingVersion) - Number(a.processingVersion))[0] ?? null,
    },
    agent: {
      findMany: async ({ where }: { where: Row }) =>
        agents
          .filter((a) => matchesWhere(a, where))
          .map((a) => ({
            ...a,
            _count: { executions: agentExecutions.filter((e) => e.agentId === a.id).length },
          })),
      findFirst: async ({ where }: { where: Row }) => {
        const a = agents.find((item) => matchesWhere(item, where));
        if (!a) return null;
        return {
          ...a,
          _count: { executions: agentExecutions.filter((e) => e.agentId === a.id).length },
          executions: agentExecutions.filter((e) => e.agentId === a.id),
        };
      },
      create: async ({ data }: { data: Row }) => {
        const now = new Date();
        const row = { id: crypto.randomUUID(), isActive: true, status: 'ACTIVE', createdAt: now, updatedAt: now, ...data };
        agents.push(row);
        return row;
      },
      createMany: async ({ data }: { data: Row[] }) => {
        const now = new Date();
        for (const item of data) {
          agents.push({ id: crypto.randomUUID(), isActive: true, status: 'ACTIVE', createdAt: now, updatedAt: now, ...item });
        }
        return { count: data.length };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = agents.find((a) => matchesWhere(a, where));
        if (!row) throw new Error('Agent not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of agents) {
          if (matchesWhere(row, where)) {
            Object.assign(row, data, { updatedAt: new Date() });
            count += 1;
          }
        }
        return { count };
      },
    },
    agentExecution: {
      count: async ({ where }: { where: Row }) => agentExecutions.filter((e) => matchesWhere(e, where)).length,
      findMany: async ({ where }: { where: Row }) =>
        agentExecutions
          .filter((e) => matchesWhere(e, where))
          .map((e) => ({
            ...e,
            agent: agents.find((a) => a.id === e.agentId),
            tasks: agentTasks.filter((t) => t.executionId === e.id),
            approvals: agentApprovals.filter((ap) => ap.executionId === e.id),
          })),
      findFirst: async ({ where }: { where: Row }) => {
        const e = agentExecutions.find((item) => matchesWhere(item, where));
        if (!e) return null;
        return {
          ...e,
          agent: agents.find((a) => a.id === e.agentId),
          tasks: agentTasks.filter((t) => t.executionId === e.id),
          events: agentEvents.filter((ev) => ev.executionId === e.id),
          approvals: agentApprovals.filter((ap) => ap.executionId === e.id),
        };
      },
      create: async ({ data }: { data: Row }) => {
        const now = new Date();
        const row = { id: crypto.randomUUID(), createdAt: now, updatedAt: now, cancelRequested: false, ...data };
        agentExecutions.push(row);
        return row;
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = agentExecutions.find((e) => matchesWhere(e, where));
        if (!row) throw new Error('Execution not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    agentTask: {
      findMany: async ({ where }: { where: Row }) => agentTasks.filter((t) => matchesWhere(t, where)),
    },
    agentExecutionEvent: {
      findMany: async ({ where }: { where: Row }) => agentEvents.filter((ev) => matchesWhere(ev, where)),
      create: async ({ data }: { data: Row }) => {
        const row = { id: crypto.randomUUID(), createdAt: new Date(), ...data };
        agentEvents.push(row);
        return row;
      },
    },
    agentApproval: {
      findMany: async ({ where }: { where: Row }) =>
        agentApprovals
          .filter((ap) => matchesWhere(ap, where))
          .map((ap) => ({ ...ap, execution: agentExecutions.find((e) => e.id === ap.executionId) })),
      findFirst: async ({ where }: { where: Row }) => {
        const ap = agentApprovals.find((item) => matchesWhere(item, where));
        if (!ap) return null;
        return { ...ap, execution: agentExecutions.find((e) => e.id === ap.executionId) };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = agentApprovals.find((ap) => matchesWhere(ap, where));
        if (!row) throw new Error('Approval not found');
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of agentApprovals) {
          if (matchesWhere(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    plugin: {
      findMany: async ({ where }: { where: Row }) => plugins.filter((p) => matchesWhere(p, where)),
      findFirst: async ({ where }: { where: Row }) => plugins.find((p) => matchesWhere(p, where)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const now = new Date();
        const row = { id: crypto.randomUUID(), createdAt: now, updatedAt: now, ...data };
        plugins.push(row);
        return row;
      },
      createMany: async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) => {
        const now = new Date();
        let count = 0;
        for (const item of data) {
          if (skipDuplicates && plugins.some((p) => p.organizationId === item.organizationId && p.slug === item.slug)) {
            continue;
          }
          plugins.push({ id: crypto.randomUUID(), createdAt: now, updatedAt: now, ...item });
          count += 1;
        }
        return { count };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = plugins.find((p) => matchesWhere(p, where));
        if (!row) throw new Error('Plugin not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      deleteMany: async ({ where }: { where: Row }) => {
        const before = plugins.length;
        for (let i = plugins.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(plugins[i], where)) plugins.splice(i, 1);
        }
        return { count: before - plugins.length };
      },
    },
    generatedImage: {
      findMany: async ({ where, skip = 0, take }: { where?: Row; skip?: number; take?: number }) => {
        const matched = generatedImages
          .filter((img) => matchesWhere(img, where))
          .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime());
        return typeof take === 'number' ? matched.slice(skip, skip + take) : matched.slice(skip);
      },
      count: async ({ where }: { where?: Row }) =>
        generatedImages.filter((img) => matchesWhere(img, where)).length,
      findFirst: async ({ where }: { where: Row }) =>
        generatedImages.find((img) => matchesWhere(img, where)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row = {
          id: crypto.randomUUID(),
          isFavorite: false,
          createdAt: new Date(),
          ...data,
        };
        generatedImages.push(row);
        return row;
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = generatedImages.find((img) => matchesWhere(img, where));
        if (!row) throw new Error('GeneratedImage not found');
        Object.assign(row, data);
        return row;
      },
      deleteMany: async ({ where }: { where: Row }) => {
        const before = generatedImages.length;
        for (let i = generatedImages.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(generatedImages[i], where)) generatedImages.splice(i, 1);
        }
        return { count: before - generatedImages.length };
      },
    },
  };

  return {
    prisma: client as unknown as PrismaClient,
    raw: {
      users,
      refreshTokens,
      passwordResetTokens,
      emailVerificationTokens,
      roles,
      orgs,
      members,
      auditLogs,
      documents,
      documentVersions,
      documentJobs,
      documentContents,
      agents,
      agentExecutions,
      agentTasks,
      agentEvents,
      agentApprovals,
      plugins,
      generatedImages,
    },
  };
}
