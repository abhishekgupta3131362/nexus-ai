import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { resetEnvCacheForTest } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { CacheService, type CacheClientLike } from '../services/cache.service.js';
import { createTestPrismaHarness } from './testPrismaHarness.js';

function createFakeRedis(): CacheClientLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    isReady: true,
    store,
    async get(k) {
      return store.get(k) ?? null;
    },
    async set(k, v) {
      store.set(k, v);
      return 'OK';
    },
    async del(k) {
      const keys = Array.isArray(k) ? k : [k];
      let removed = 0;
      for (const key of keys) {
        if (store.delete(key)) removed += 1;
      }
      return removed;
    },
    async incr(k) {
      const next = Number(store.get(k) ?? '1') + 1;
      store.set(k, String(next));
      return next;
    },
    async expire() {
      return 1;
    },
  };
}

describe('Redis CacheService & cached API routes', () => {
  const logger = createLogger('silent');

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/test';
    process.env.REDIS_URL = 'redis://localhost:6379/0';
    process.env.JWT_SECRET = 'test-secret-with-more-than-16-chars';
    process.env.AI_SERVICE_URL = 'http://localhost:8000';
    process.env.REQUIRE_EMAIL_VERIFICATION = 'false';
    process.env.CSRF_ENABLED = 'false';
    resetEnvCacheForTest();
  });

  it('stores JSON in Redis and invalidates namespaces via O(1) version bump', async () => {
    const fakeRedis = createFakeRedis();
    const cache = new CacheService(fakeRedis, logger);

    expect(cache.storeMode).toBe('redis');
    await cache.setJson('demo:k', { ok: true }, 60);
    const hit = await cache.getJson<{ ok: boolean }>('demo:k');
    expect(hit).toEqual({ hit: true, value: { ok: true }, store: 'redis' });

    expect(await cache.getVersion('gallery:org1')).toBe(1);
    expect(await cache.bumpVersion('gallery:org1')).toBe(2);
    expect(await cache.getVersion('gallery:org1')).toBe(2);

    await cache.del('demo:k');
    expect(await cache.getJson('demo:k')).toEqual({ hit: false });
  });

  it('serves MISS -> HIT from Redis on GET /api/v1/images and invalidates on save/delete', async () => {
    const fakeRedis = createFakeRedis();
    const prisma = createTestPrismaHarness().prisma;
    const app = createApp({
      logger,
      prisma,
      redisClient: fakeRedis,
      healthDeps: {
        checkDatabase: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 1 }),
        checkRedis: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 1 }),
        checkAiService: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 1 }),
      },
    });

    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Cache Tester',
      email: 'cache@example.com',
      password: 'StrongPassword123',
    });
    const login = await request(app).post('/api/v1/auth/login').send({
      email: 'cache@example.com',
      password: 'StrongPassword123',
    });
    const token = login.body.accessToken as string;
    const orgId = reg.body.organization.id as string;

    const r1 = await request(app)
      .get('/api/v1/images')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', orgId);
    expect(r1.status).toBe(200);
    expect(r1.headers['x-cache']).toBe('MISS');
    expect(r1.headers['x-cache-store']).toBe('redis');

    const r2 = await request(app)
      .get('/api/v1/images')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', orgId);
    expect(r2.status).toBe(200);
    expect(r2.headers['x-cache']).toBe('HIT');
    expect(r2.headers['x-cache-store']).toBe('redis');

    // Saving a new image bumps gallery version -> next GET must be MISS
    const save = await request(app)
      .post('/api/v1/images/save')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', orgId)
      .send({
        prompt: 'cached sunset',
        aspectRatio: '1:1',
        provider: 'pollinations',
        model: 'image.pollinations.ai (direct)',
        mimeType: 'image/jpeg',
        width: 1024,
        height: 1024,
        latencyMs: 500,
        imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
      });
    expect(save.status).toBe(201);

    const r3 = await request(app)
      .get('/api/v1/images')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', orgId);
    expect(r3.status).toBe(200);
    expect(r3.headers['x-cache']).toBe('MISS');
    expect(r3.body.data).toHaveLength(1);
  });
});
