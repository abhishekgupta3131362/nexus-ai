import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { resetEnvCacheForTest } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createTestPrismaHarness } from './testPrismaHarness.js';

describe('Image generation API (/api/v1/images)', () => {
  const logger = createLogger('silent');
  let prisma: ReturnType<typeof createTestPrismaHarness>['prisma'];
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/test';
    process.env.REDIS_URL = 'redis://localhost:6379/0';
    process.env.JWT_SECRET = 'test-secret-with-more-than-16-chars';
    process.env.AI_SERVICE_URL = 'http://localhost:8000';
    process.env.REQUIRE_EMAIL_VERIFICATION = 'false';
    process.env.CSRF_ENABLED = 'false';
    resetEnvCacheForTest();

    prisma = createTestPrismaHarness().prisma;
    app = createApp({
      logger,
      prisma,
      healthDeps: {
        checkDatabase: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 1 }),
        checkRedis: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 1 }),
        checkAiService: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 1 }),
      },
    });
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post('/api/v1/images/generate').send({ prompt: 'a sunset' });
    expect(res.status).toBe(401);
  });

  it('validates empty prompts and invalid aspect ratios for authenticated users', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Image Tester',
      email: 'img@example.com',
      password: 'StrongPassword123',
    });
    expect(reg.status).toBe(201);
    const login = await request(app).post('/api/v1/auth/login').send({
      email: 'img@example.com',
      password: 'StrongPassword123',
    });
    expect(login.status).toBe(200);
    const token = login.body.accessToken as string;
    const orgId = reg.body.organization.id as string;

    const bad = await request(app)
      .post('/api/v1/images/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', orgId)
      .send({ prompt: '   ', aspectRatio: '21:9' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });
});
