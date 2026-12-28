import { PrismaClient } from '@prisma/client';
import type { Logger } from '../config/logger.js';

export interface DatabaseClientHandle {
  client: PrismaClient;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  checkHealth: () => Promise<{ status: 'up' | 'down'; latencyMs: number; pgvector?: boolean }>;
}

export function createDatabaseClient(logger: Logger): DatabaseClientHandle {
  const client = new PrismaClient({
    log: [{ level: 'error', emit: 'event' }],
  });

  client.$on('error', (event) => {
    logger.error({ err: event.message }, 'PostgreSQL client error');
  });

  return {
    client,
    async connect() {
      await client.$connect();
      logger.info('PostgreSQL connection pool established');
    },
    async disconnect() {
      await client.$disconnect();
      logger.info('PostgreSQL connection pool closed');
    },
    async checkHealth() {
      const start = performance.now();
      try {
        await client.$queryRaw`SELECT 1`;
        const ext = await client.$queryRaw<Array<{ exists: boolean }>>`
          SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS exists
        `;
        return {
          status: 'up',
          latencyMs: Math.round(performance.now() - start),
          pgvector: Boolean(ext[0]?.exists),
        };
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Database health check failed');
        return {
          status: 'down',
          latencyMs: Math.round(performance.now() - start),
        };
      }
    },
  };
}
