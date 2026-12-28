import jwt from 'jsonwebtoken';
import pino from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { resetEnvCacheForTest } from '../config/env.js';
import { hashToken } from '../utils/crypto.js';
import { createTestPrismaHarness, TestEmailCapture } from './testPrismaHarness.js';

function extractCookie(setCookieHeader: string[] | undefined, name: string): string | null {
  if (!setCookieHeader) return null;
  const line = setCookieHeader.find((c) => c.startsWith(`${name}=`));
  if (!line) return null;
  return decodeURIComponent(line.split(';')[0].split('=')[1] ?? '');
}

function buildTestEnv() {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/nexus_test';
  process.env.REDIS_URL = 'redis://localhost:6379/0';
  process.env.JWT_SECRET = 'super_secure_test_jwt_secret_key_12345';
  process.env.JWT_ISSUER = 'nexus-ai-backend';
  process.env.JWT_AUDIENCE = 'nexus-ai-client';
  process.env.JWT_ACCESS_EXPIRES_IN = '15m';
  process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
  process.env.CSRF_ENABLED = 'true';
  resetEnvCacheForTest();
}

describe('NEXUS AI Phase 3 — Auth, RBAC, Multi-Tenant Security Suite', () => {
  let harness: ReturnType<typeof createTestPrismaHarness>;
  let emails: TestEmailCapture;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    buildTestEnv();
    harness = createTestPrismaHarness();
    emails = new TestEmailCapture();
    app = createApp({
      logger: pino({ level: 'silent' }),
      prisma: harness.prisma,
      emailProvider: emails,
      healthDeps: {
        db: { checkHealth: async () => ({ status: 'up', latencyMs: 1, pgvector: true }) },
        redis: { checkHealth: async () => ({ status: 'up', latencyMs: 1 }) },
        checkAiService: async () => ({ status: 'up', latencyMs: 1 }),
      },
    });
  });

  async function registerAndVerify(name: string, email: string, password = 'StrongPassword123') {
    const reg = await request(app).post('/api/v1/auth/register').send({ name, email, password });
    expect(reg.status).toBe(201);
    const rawVerifyToken = emails.verificationTokens.get(email.toLowerCase())!;
    expect(rawVerifyToken).toBeTruthy();

    const ver = await request(app).post('/api/v1/auth/verify-email').send({ token: rawVerifyToken });
    expect(ver.status).toBe(200);
    return {
      userId: reg.body.user.id as string,
      orgId: reg.body.organization.id as string,
      rawVerifyToken,
    };
  }

  async function loginHelper(email: string, password = 'StrongPassword123') {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password });
    const cookies = res.headers['set-cookie'] as unknown as string[] | undefined;
    return {
      res,
      accessToken: res.body.accessToken as string,
      refreshCookie: extractCookie(cookies, 'nexus_refresh'),
      csrfCookie: extractCookie(cookies, 'nexus_csrf'),
    };
  }

  // --- REGISTRATION ---
  it('registers user, normalizes email, hashes password, creates default org & hides secrets', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Abhishek Gupta',
      email: '  USER@Example.com ',
      password: 'StrongPassword123',
    });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('user@example.com');
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.organization.id).toBeTruthy();
    expect(harness.raw.users[0].passwordHash).not.toBe('StrongPassword123');
    // Only hashed verification token stored in DB
    const rawToken = emails.verificationTokens.get('user@example.com')!;
    expect(harness.raw.emailVerificationTokens[0].tokenHash).toBe(hashToken(rawToken));
    expect(JSON.stringify(res.body)).not.toContain(rawToken);
  });

  it('rejects duplicate email, invalid email, and weak password', async () => {
    await request(app).post('/api/v1/auth/register').send({
      name: 'First',
      email: 'dup@example.com',
      password: 'StrongPassword123',
    });

    const dup = await request(app).post('/api/v1/auth/register').send({
      name: 'Second',
      email: 'DUP@example.com',
      password: 'StrongPassword123',
    });
    expect(dup.status).toBe(409);

    const badEmail = await request(app).post('/api/v1/auth/register').send({
      name: 'Bad',
      email: 'not-an-email',
      password: 'StrongPassword123',
    });
    expect(badEmail.status).toBe(400);

    const weakPwd = await request(app).post('/api/v1/auth/register').send({
      name: 'Weak',
      email: 'weak@example.com',
      password: 'short',
    });
    expect(weakPwd.status).toBe(400);
  });

  // --- LOGIN ---
  it('enforces verified & active account policies and returns generic invalid credential error', async () => {
    await request(app).post('/api/v1/auth/register').send({
      name: 'Alice',
      email: 'alice@example.com',
      password: 'StrongPassword123',
    });

    const unverified = await loginHelper('alice@example.com');
    expect(unverified.res.status).toBe(403);
    expect(unverified.res.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    // Verify Alice
    const token = emails.verificationTokens.get('alice@example.com')!;
    await request(app).post('/api/v1/auth/verify-email').send({ token });

    // Reusing verification token fails
    const reuseVer = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(reuseVer.status).toBe(400);

    // Invalid password vs unknown email return identical generic error
    const wrongPwd = await loginHelper('alice@example.com', 'WrongPassword99');
    const unknownUser = await loginHelper('nobody@example.com', 'WrongPassword99');
    expect(wrongPwd.res.status).toBe(401);
    expect(unknownUser.res.status).toBe(401);
    expect(wrongPwd.res.body.error.message).toBe(unknownUser.res.body.error.message);

    // Valid login succeeds with HttpOnly refresh cookie & CSRF token
    const ok = await loginHelper('alice@example.com');
    expect(ok.res.status).toBe(200);
    expect(ok.accessToken).toBeTruthy();
    expect(ok.refreshCookie).toBeTruthy();
    expect(ok.csrfCookie).toBeTruthy();
    // Raw refresh token must NOT be stored in DB
    expect(harness.raw.refreshTokens[0].tokenHash).toBe(hashToken(ok.refreshCookie!));

    // Disable account
    harness.raw.users[0].isActive = false;
    const disabled = await loginHelper('alice@example.com');
    expect(disabled.res.status).toBe(403);
    expect(disabled.res.body.error.code).toBe('ACCOUNT_DISABLED');
  });

  // --- TOKENS, ROTATION, REUSE DETECTION, CONCURRENCY, CSRF ---
  it('rejects expired and malformed access tokens', async () => {
    const expired = jwt.sign(
      { sub: '00000000-0000-0000-0000-000000000001', sid: '00000000-0000-0000-0000-000000000002' },
      process.env.JWT_SECRET!,
      { issuer: 'nexus-ai-backend', audience: 'nexus-ai-client', expiresIn: '-10s' },
    );

    const r1 = await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${expired}`);
    expect(r1.status).toBe(401);
    expect(r1.body.error.code).toBe('TOKEN_EXPIRED');

    const r2 = await request(app).get('/api/v1/users/me').set('Authorization', 'Bearer malformed.jwt');
    expect(r2.status).toBe(401);
    expect(r2.body.error.code).toBe('INVALID_TOKEN');
  });

  it('rotates refresh tokens, detects reuse revoking entire family, and blocks missing CSRF', async () => {
    await registerAndVerify('Bob', 'bob@example.com');
    const login = await loginHelper('bob@example.com');

    // Missing CSRF header when refresh cookie is sent must fail
    const noCsrf = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`nexus_refresh=${login.refreshCookie}`]);
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe('CSRF_INVALID');

    // Legitimate rotation succeeds
    const rotated = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`nexus_refresh=${login.refreshCookie}`, `nexus_csrf=${login.csrfCookie}`])
      .set('X-CSRF-Token', login.csrfCookie!);
    expect(rotated.status).toBe(200);
    const rotatedCookies = rotated.headers['set-cookie'] as unknown as string[];
    const newRefresh = extractCookie(rotatedCookies, 'nexus_refresh')!;
    const newCsrf = extractCookie(rotatedCookies, 'nexus_csrf')!;
    expect(newRefresh).not.toBe(login.refreshCookie);

    // Reusing OLD refresh token triggers family revocation!
    const reuse = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`nexus_refresh=${login.refreshCookie}`, `nexus_csrf=${login.csrfCookie}`])
      .set('X-CSRF-Token', login.csrfCookie!);
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    // Even the NEW refresh token in the same family is now revoked!
    const afterReuse = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`nexus_refresh=${newRefresh}`, `nexus_csrf=${newCsrf}`])
      .set('X-CSRF-Token', newCsrf);
    expect(afterReuse.status).toBe(401);
  });

  it('prevents concurrent double-rotation with the same refresh token', async () => {
    await registerAndVerify('Carol', 'carol@example.com');
    const login = await loginHelper('carol@example.com');

    const [a, b] = await Promise.all([
      request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', [`nexus_refresh=${login.refreshCookie}`, `nexus_csrf=${login.csrfCookie}`])
        .set('X-CSRF-Token', login.csrfCookie!),
      request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', [`nexus_refresh=${login.refreshCookie}`, `nexus_csrf=${login.csrfCookie}`])
        .set('X-CSRF-Token', login.csrfCookie!),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 401]);
  });

  // --- RBAC & MULTI-TENANT AUTHORIZATION ---
  it('enforces multi-tenant isolation and RBAC permissions', async () => {
    const orgA = await registerAndVerify('Alice', 'alice@org-a.com');
    const orgB = await registerAndVerify('Bob', 'bob@org-b.com');

    const loginA = await loginHelper('alice@org-a.com');

    // Alice CAN access Org A
    const okA = await request(app)
      .get(`/api/v1/organizations/${orgA.orgId}`)
      .set('Authorization', `Bearer ${loginA.accessToken}`);
    expect(okA.status).toBe(200);

    // Alice CANNOT access Org B (cross-tenant prevention)
    const crossTenant = await request(app)
      .get(`/api/v1/organizations/${orgB.orgId}`)
      .set('Authorization', `Bearer ${loginA.accessToken}`);
    expect(crossTenant.status).toBe(403);
    expect(crossTenant.body.error.code).toBe('ORGANIZATION_ACCESS_DENIED');

    // Downgrade Alice to VIEWER in Org A -> allowed document:read, denied document:create
    const viewerRole = harness.raw.roles.find((r) => r.name === 'VIEWER')!;
    harness.raw.members.find((m) => m.userId === orgA.userId)!.roleId = viewerRole.id;

    const readOk = await request(app)
      .get(`/api/v1/organizations/${orgA.orgId}/documents`)
      .set('Authorization', `Bearer ${loginA.accessToken}`);
    expect(readOk.status).toBe(200);

    const createDenied = await request(app)
      .post(`/api/v1/organizations/${orgA.orgId}/documents`)
      .set('Authorization', `Bearer ${loginA.accessToken}`);
    expect(createDenied.status).toBe(403);
    expect(createDenied.body.error.code).toBe('FORBIDDEN');
  });

  // --- PASSWORD RESET & LOGOUT ---
  it('handles forgot/reset password securely, rejects invalid/expired tokens, and revokes old sessions', async () => {
    await registerAndVerify('Dave', 'dave@example.com');
    const login = await loginHelper('dave@example.com');

    // Unknown email gets identical 200 generic message (no enumeration)
    const unknown = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'ghost@example.com' });
    const known = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'dave@example.com' });
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    expect(unknown.body.message).toBe(known.body.message);

    // Invalid token
    const badToken = await request(app).post('/api/v1/auth/reset-password').send({
      token: 'invalid_token_value_123456',
      newPassword: 'NewStrongPassword456',
    });
    expect(badToken.status).toBe(400);

    // Expired token
    const rawReset = emails.resetTokens.get('dave@example.com')!;
    const dbToken = harness.raw.passwordResetTokens[0];
    const savedExpiry = dbToken.expiresAt;
    dbToken.expiresAt = new Date(Date.now() - 60_000);
    const expiredReset = await request(app).post('/api/v1/auth/reset-password').send({
      token: rawReset,
      newPassword: 'NewStrongPassword456',
    });
    expect(expiredReset.status).toBe(400);
    expect(expiredReset.body.error.code).toBe('RESET_TOKEN_EXPIRED');

    // Valid reset invalidates existing session
    dbToken.expiresAt = savedExpiry;
    const okReset = await request(app).post('/api/v1/auth/reset-password').send({
      token: rawReset,
      newPassword: 'NewStrongPassword456',
    });
    expect(okReset.status).toBe(200);

    const oldSessionCall = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${login.accessToken}`);
    expect(oldSessionCall.status).toBe(401);
    expect(oldSessionCall.body.error.code).toBe('SESSION_REVOKED');

    const newLogin = await loginHelper('dave@example.com', 'NewStrongPassword456');
    expect(newLogin.res.status).toBe(200);
  });

  it('revokes sessions on logout-all and exposes OpenAPI spec', async () => {
    await registerAndVerify('Eve', 'eve@example.com');
    const s1 = await loginHelper('eve@example.com');
    const s2 = await loginHelper('eve@example.com');

    const logoutAll = await request(app)
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${s1.accessToken}`);
    expect(logoutAll.status).toBe(200);
    expect(logoutAll.body.revokedSessions).toBe(2);

    const checkS2 = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${s2.accessToken}`);
    expect(checkS2.status).toBe(401);

    const spec = await request(app).get('/api/v1/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.paths['/auth/register']).toBeTruthy();
    expect(spec.body.paths['/auth/refresh']).toBeTruthy();
  });
});
