import { Router } from 'express';
import type { DatabaseClientHandle } from '../database/prisma.js';
import type { RedisClientHandle } from '../database/redis.js';
import { checkAiServiceHealth } from '../services/aiServiceClient.js';
import { getEnv } from '../config/env.js';

export interface HealthDependencies {
  db: Pick<DatabaseClientHandle, 'checkHealth'>;
  redis: Pick<RedisClientHandle, 'checkHealth'>;
  checkAiService?: () => Promise<{ status: 'up' | 'down'; latencyMs: number }>;
}

export function createHealthRouter(deps: HealthDependencies): Router {
  const router = Router();
  const checkAi = deps.checkAiService ?? checkAiServiceHealth;

  // Lightweight liveness probe for container platforms (Render, Kubernetes)
  router.get('/live', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'nexus-backend',
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/health', async (_req, res) => {
    const env = getEnv();
    const [database, redis, aiService] = await Promise.all([
      deps.db.checkHealth(),
      deps.redis.checkHealth(),
      checkAi(),
    ]);

    const allUp = database.status === 'up' && redis.status === 'up' && aiService.status === 'up';
    const coreUp = database.status === 'up' && redis.status === 'up';

    const status = allUp ? 'ok' : coreUp ? 'degraded' : 'error';
    const httpCode = coreUp ? 200 : 503;

    res.status(httpCode).json({
      status,
      service: 'nexus-backend',
      environment: env.NODE_ENV,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Number(process.uptime().toFixed(2)),
      dependencies: {
        database,
        redis,
        aiService,
      },
    });
  });

  return router;
}
