import type { Prisma, PrismaClient } from '@prisma/client';
import type { Logger } from '../config/logger.js';
import type { RequestMeta } from '../types/auth.js';

export interface AuditEntry {
  userId?: string | null;
  organizationId?: string | null;
  action: string;
  resource: string;
  meta?: RequestMeta;
}

type AuditDbClient = PrismaClient | Prisma.TransactionClient;

export class AuditService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
  ) {}

  async log(entry: AuditEntry, tx?: AuditDbClient): Promise<void> {
    const db = tx ?? this.prisma;
    try {
      await db.auditLog.create({
        data: {
          userId: entry.userId ?? null,
          organizationId: entry.organizationId ?? null,
          action: entry.action,
          resource: entry.resource,
          ipAddress: entry.meta?.ipAddress ?? null,
          userAgent: entry.meta?.userAgent ? entry.meta.userAgent.slice(0, 512) : null,
        },
      });
    } catch (err) {
      // Never break user response for non-critical audit write failure; log safely without secrets.
      this.logger.error(
        { action: entry.action, resource: entry.resource, err: err instanceof Error ? err.message : 'unknown' },
        'Failed to persist audit log entry',
      );
    }
  }
}
