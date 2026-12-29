import http from 'node:http';
import { createApp } from './src/app.js';
import { getEnv } from './src/config/env.js';
import { createLogger } from './src/config/logger.js';
import { createDatabaseClient } from './src/database/prisma.js';
import { createRedisClient } from './src/database/redis.js';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const logger = createLogger();
  const db = createDatabaseClient(logger);
  const redis = createRedisClient(logger);

  const app = createApp({
    logger,
    healthDeps: { db, redis },
    prisma: db.client,
    redisClient: redis.client,
  });

  const server = http.createServer(app);
  // Keep requestTimeout generous (120s) so SSE streams and Render cold starts are never killed mid-flight.
  server.requestTimeout = Math.max(env.REQUEST_TIMEOUT_MS, 120_000);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'NEXUS AI Backend listening');
  });

  // Connect dependencies without blocking HTTP readiness / health endpoint responses.
  void db.connect().catch((err) => {
    logger.warn(
      { err: err instanceof Error ? err.message : 'unknown' },
      'Initial PostgreSQL connection failed',
    );
  });

  void redis.connect().catch((err) => {
    logger.warn(
      { err: err instanceof Error ? err.message : 'unknown' },
      'Initial Redis connection failed',
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');

    server.close(async (closeErr) => {
      if (closeErr) {
        logger.error({ err: closeErr }, 'HTTP server close error');
      }
      await Promise.allSettled([db.disconnect(), redis.disconnect()]);
      logger.info('Shutdown complete');
      process.exit(closeErr ? 1 : 0);
    });

    // Force exit safety timer
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('Fatal backend startup error:', err);
  process.exit(1);
});
