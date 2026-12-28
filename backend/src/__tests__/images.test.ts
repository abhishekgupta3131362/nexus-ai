import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { resetEnvCacheForTest } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createTestPrismaHarness } from './testPrismaHarness.js';

describe('Image generation & persistent gallery API (/api/v1/images)', () => {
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function registerAndLogin(email: string, name: string) {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name,
      email,
      password: 'StrongPassword123',
    });
    expect(reg.status).toBe(201);
    const login = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'StrongPassword123',
    });
    expect(login.status).toBe(200);
    return { token: login.body.accessToken as string, orgId: reg.body.organization.id as string };
  }

  it('rejects unauthenticated requests with 401', async () => {
    const res1 = await request(app).post('/api/v1/images/generate').send({ prompt: 'a sunset' });
    const res2 = await request(app).get('/api/v1/images');
    expect(res1.status).toBe(401);
    expect(res2.status).toBe(401);
  });

  it('validates empty prompts and invalid aspect ratios for authenticated users', async () => {
    const { token, orgId } = await registerAndLogin('img@example.com', 'Image Tester');

    const bad = await request(app)
      .post('/api/v1/images/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', orgId)
      .send({ prompt: '   ', aspectRatio: '21:9' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('persists generated images, supports search/favorite/delete, and isolates tenants', async () => {
    const orgA = await registerAndLogin('owner-a@example.com', 'Owner A');
    const orgB = await registerAndLogin('owner-b@example.com', 'Owner B');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
          mimeType: 'image/jpeg',
          provider: 'pollinations',
          model: 'image.pollinations.ai',
          prompt: 'warm orange glass workspace',
          width: 1024,
          height: 576,
          latencyMs: 1450,
        }),
      }),
    );

    const created = await request(app)
      .post('/api/v1/images/generate')
      .set('Authorization', `Bearer ${orgA.token}`)
      .set('X-Organization-Id', orgA.orgId)
      .send({ prompt: 'warm orange glass workspace', aspectRatio: '16:9', provider: 'pollinations' });

    expect(created.status).toBe(201);
    expect(created.body.id).toBeTruthy();
    const imageId = created.body.id as string;

    // Org A can list & search
    const listA = await request(app)
      .get('/api/v1/images?search=orange')
      .set('Authorization', `Bearer ${orgA.token}`)
      .set('X-Organization-Id', orgA.orgId);
    expect(listA.status).toBe(200);
    expect(listA.body.data).toHaveLength(1);
    expect(listA.body.pagination.total).toBe(1);

    // Org B cannot see, favorite, or delete Org A's image
    const listB = await request(app)
      .get('/api/v1/images')
      .set('Authorization', `Bearer ${orgB.token}`)
      .set('X-Organization-Id', orgB.orgId);
    expect(listB.status).toBe(200);
    expect(listB.body.data).toHaveLength(0);

    const crossFav = await request(app)
      .patch(`/api/v1/images/${imageId}/favorite`)
      .set('Authorization', `Bearer ${orgB.token}`)
      .set('X-Organization-Id', orgB.orgId)
      .send({ isFavorite: true });
    expect(crossFav.status).toBe(404);

    const crossDel = await request(app)
      .delete(`/api/v1/images/${imageId}`)
      .set('Authorization', `Bearer ${orgB.token}`)
      .set('X-Organization-Id', orgB.orgId);
    expect(crossDel.status).toBe(404);

    // Org A can favorite, filter favorites, and delete
    const favA = await request(app)
      .patch(`/api/v1/images/${imageId}/favorite`)
      .set('Authorization', `Bearer ${orgA.token}`)
      .set('X-Organization-Id', orgA.orgId)
      .send({ isFavorite: true });
    expect(favA.status).toBe(200);
    expect(favA.body.isFavorite).toBe(true);

    const favList = await request(app)
      .get('/api/v1/images?favoritesOnly=true')
      .set('Authorization', `Bearer ${orgA.token}`)
      .set('X-Organization-Id', orgA.orgId);
    expect(favList.body.data).toHaveLength(1);

    const delA = await request(app)
      .delete(`/api/v1/images/${imageId}`)
      .set('Authorization', `Bearer ${orgA.token}`)
      .set('X-Organization-Id', orgA.orgId);
    expect(delA.status).toBe(200);
    expect(delA.body.deleted).toBe(true);
  });
});
