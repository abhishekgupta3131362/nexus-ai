import { createClient, type RedisClientType } from 'redis';
import type { Logger } from '../config/logger.js';
import { getEnv } from '../config/env.js';

export interface RedisClientHandle {
  client: RedisClientType;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  checkHealth: () => Promise<{ status: 'up' | 'down'; latencyMs: number }>;
}

export function createRedisClient(logger: Logger): RedisClientHandle {
  const env = getEnv();
  const client: RedisClientType = createClient({
    url: env.REDIS_URL,
    socket: {
      connectTimeout: 3000,
      reconnectStrategy: (retries) => {
        if (retries > 10) return new Error('Redis reconnect retry limit exceeded');
        return Math.min(retries * 200, 3000);
      },
    },
  });

  client.on('error', (err) => {
    logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Redis client error');
  });

  client.on('reconnecting', () => {
    logger.info('Redis client reconnecting');
  });

  return {
    client,
    async connect() {
      if (!client.isOpen) {
        await client.connect();
        logger.info('Redis connection established');
      }
    },
    async disconnect() {
      if (client.isOpen) {
        await client.quit();
        logger.info('Redis connection closed');
      }
    },
    async checkHealth() {
      const start = performance.now();
      try {
        if (!client.isReady) {
          return { status: 'down', latencyMs: Math.round(performance.now() - start) };
        }
        const pong = await client.ping();
        return {
          status: pong === 'PONG' ? 'up' : 'down',
          latencyMs: Math.round(performance.now() - start),
        };
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Redis health check failed');
        return {
          status: 'down',
          latencyMs: Math.round(performance.now() - start),
        };
      }
    },
  };
}
