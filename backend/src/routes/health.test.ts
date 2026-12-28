import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import { createApp } from '../app.js';
import { resetEnvCacheForTest } from '../config/env.js';

describe('Backend health & error handling', () => {
  beforeAll(() => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/nexus_test';
    process.env.REDIS_URL = 'redis://localhost:6379/0';
    process.env.JWT_SECRET = 'test_secret_at_least_16_chars';
    process.env.AI_SERVICE_URL = 'http://localhost:8000';
    resetEnvCacheForTest();
  });

  it('returns 200 ok when all dependencies report up without leaking secrets', async () => {
    const app = createApp({
      logger: pino({ level: 'silent' }),
      healthDeps: {
        db: { checkHealth: async () => ({ status: 'up', latencyMs: 4, pgvector: true }) },
        redis: { checkHealth: async () => ({ status: 'up', latencyMs: 2 }) },
        checkAiService: async () => ({ status: 'up', latencyMs: 7 }),
      },
    });

    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.dependencies.database.pgvector).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('DATABASE_URL');
    expect(JSON.stringify(res.body)).not.toContain('test_secret');
  });

  it('returns 503 error when database is down', async () => {
    const app = createApp({
      logger: pino({ level: 'silent' }),
      healthDeps: {
        db: { checkHealth: async () => ({ status: 'down', latencyMs: 1 }) },
        redis: { checkHealth: async () => ({ status: 'up', latencyMs: 1 }) },
        checkAiService: async () => ({ status: 'up', latencyMs: 2 }),
      },
    });

    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('error');
  });

  it('returns structured 404 with requestId for unknown routes', async () => {
    const app = createApp({
      logger: pino({ level: 'silent' }),
      healthDeps: {
        db: { checkHealth: async () => ({ status: 'up', latencyMs: 1 }) },
        redis: { checkHealth: async () => ({ status: 'up', latencyMs: 1 }) },
        checkAiService: async () => ({ status: 'up', latencyMs: 1 }),
      },
    });

    const res = await request(app).get('/api/v1/nonexistent');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.requestId).toBeTruthy();
  });
});
