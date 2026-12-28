import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { resetEnvCacheForTest } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createTestPrismaHarness, TestEmailCapture } from './testPrismaHarness.js';

describe('Plugins Marketplace & Custom Connectors API', () => {
  let app: ReturnType<typeof createApp>;
  let raw: ReturnType<typeof createTestPrismaHarness>['raw'];
  let emailCapture: TestEmailCapture;

  const registerAndLogin = async (email: string, name: string) => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name,
      email,
      password: 'StrongPassword123!',
    });
    expect(reg.status).toBe(201);
    const verifyToken = emailCapture.verificationTokens.get(email.toLowerCase())!;
    await request(app).post('/api/v1/auth/verify-email').send({ token: verifyToken });
    const login = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'StrongPassword123!',
    });
    expect(login.status).toBe(200);
    return {
      token: login.body.accessToken as string,
      orgId: reg.body.organization.id as string,
    };
  };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
    process.env.REDIS_URL = 'redis://localhost:6379/0';
    process.env.JWT_SECRET = 'test_jwt_secret_at_least_32_characters_long';
    process.env.CSRF_ENABLED = 'false';
    resetEnvCacheForTest();

    const harness = createTestPrismaHarness();
    raw = harness.raw;
    emailCapture = new TestEmailCapture();
    app = createApp({
      logger: createLogger('silent'),
      healthDeps: {
        db: { checkHealth: async () => ({ status: 'up', latencyMs: 1, pgvector: true }) },
        redis: { checkHealth: async () => ({ status: 'up', latencyMs: 1 }) },
        checkAiService: async () => ({ status: 'up', latencyMs: 1 }),
      },
      prisma: harness.prisma,
      emailProvider: emailCapture,
    });
  });

  it('rejects unauthenticated access', async () => {
    expect((await request(app).get('/api/v1/plugins')).status).toBe(401);
    expect((await request(app).get('/api/v1/plugins/catalog')).status).toBe(401);
  });

  it('auto-seeds built-ins, installs custom plugin with encrypted secret masked, blocks SSRF, and isolates tenants', async () => {
    const ownerA = await registerAndLogin('plug-a@nexus.test', 'Owner A');
    const ownerB = await registerAndLogin('plug-b@nexus.test', 'Owner B');

    const catalog = await request(app)
      .get('/api/v1/plugins/catalog')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId);
    expect(catalog.status).toBe(200);
    expect(catalog.body.data.length).toBeGreaterThanOrEqual(5);

    const list = await request(app)
      .get('/api/v1/plugins')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId);
    expect(list.status).toBe(200);
    expect(list.body.data.some((p: { pluginType: string }) => p.pluginType === 'BUILTIN')).toBe(true);

    // SSRF guards block http, localhost, private & metadata IPs
    for (const badUrl of [
      'http://api.example.com',
      'https://localhost:8000/internal',
      'https://127.0.0.1/secret',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/admin',
    ]) {
      const blocked = await request(app)
        .post('/api/v1/plugins')
        .set('Authorization', `Bearer ${ownerA.token}`)
        .set('X-Organization-Id', ownerA.orgId)
        .send({ name: 'Bad Plugin', pluginType: 'OPENAPI_HTTP', endpointUrl: badUrl });
      expect(blocked.status).toBe(400);
    }

    // Install valid HTTPS custom plugin with secret
    const created = await request(app)
      .post('/api/v1/plugins')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId)
      .send({
        name: 'Custom Search API',
        category: 'search',
        pluginType: 'OPENAPI_HTTP',
        endpointUrl: 'https://api.tavily.com/search',
        authType: 'BEARER',
        secretValue: 'tvly-super-secret-6789',
        capabilities: ['web_search'],
        requiresApproval: false,
      });
    expect(created.status).toBe(201);
    expect(created.body.hasSecret).toBe(true);
    expect(created.body.secretHint).toBe('••••6789');
    expect(JSON.stringify(created.body)).not.toContain('tvly-super-secret-6789');
    expect(String(raw.plugins.find((p) => p.id === created.body.id)?.encryptedSecret)).not.toContain('tvly-super-secret');

    const pluginId = created.body.id as string;

    // Cross-tenant isolation: Org B cannot modify or delete Org A's plugin
    const crossPatch = await request(app)
      .patch(`/api/v1/plugins/${pluginId}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .set('X-Organization-Id', ownerB.orgId)
      .send({ isEnabled: false });
    expect(crossPatch.status).toBe(404);

    const crossDelete = await request(app)
      .delete(`/api/v1/plugins/${pluginId}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .set('X-Organization-Id', ownerB.orgId);
    expect(crossDelete.status).toBe(404);

    // Owner A toggles and deletes cleanly
    const patch = await request(app)
      .patch(`/api/v1/plugins/${pluginId}`)
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId)
      .send({ isEnabled: false });
    expect(patch.status).toBe(200);
    expect(patch.body.isEnabled).toBe(false);

    const del = await request(app)
      .delete(`/api/v1/plugins/${pluginId}`)
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('X-Organization-Id', ownerA.orgId);
    expect(del.status).toBe(200);
  });
});
