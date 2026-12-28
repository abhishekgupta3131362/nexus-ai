import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { resetEnvCacheForTest } from '../config/env.js';
import type { DocumentQueueClient, EnqueueDocumentJobPayload } from '../services/documentQueue.service.js';
import { LocalStorageService } from '../services/storage/local-storage.service.js';
import { createTestPrismaHarness, TestEmailCapture } from './testPrismaHarness.js';

class CapturingQueue implements DocumentQueueClient {
  public dispatched: EnqueueDocumentJobPayload[] = [];
  async enqueueProcessing(payload: EnqueueDocumentJobPayload) {
    this.dispatched.push(payload);
    return { dispatched: true };
  }
}

describe('NEXUS AI Phase 4 — Document Management & Upload Security Suite', () => {
  let tmpStorageDir: string;
  let storage: LocalStorageService;
  let queue: CapturingQueue;
  let harness: ReturnType<typeof createTestPrismaHarness>;
  let emails: TestEmailCapture;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-doc-test-'));
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/nexus_test';
    process.env.REDIS_URL = 'redis://localhost:6379/0';
    process.env.JWT_SECRET = 'super_secure_test_jwt_secret_key_12345';
    process.env.MAX_UPLOAD_SIZE_MB = '1';
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
    resetEnvCacheForTest();

    storage = new LocalStorageService(tmpStorageDir);
    queue = new CapturingQueue();
    harness = createTestPrismaHarness();
    emails = new TestEmailCapture();

    app = createApp({
      logger: pino({ level: 'silent' }),
      prisma: harness.prisma,
      emailProvider: emails,
      storageService: storage,
      documentQueueClient: queue,
      healthDeps: {
        db: { checkHealth: async () => ({ status: 'up', latencyMs: 1, pgvector: true }) },
        redis: { checkHealth: async () => ({ status: 'up', latencyMs: 1 }) },
        checkAiService: async () => ({ status: 'up', latencyMs: 1 }),
      },
    });
  });

  afterEach(async () => {
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  });

  async function createVerifiedUser(name: string, email: string) {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name,
      email,
      password: 'StrongPassword123',
    });
    const rawToken = emails.verificationTokens.get(email.toLowerCase())!;
    await request(app).post('/api/v1/auth/verify-email').send({ token: rawToken });
    const login = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'StrongPassword123',
    });
    return {
      userId: reg.body.user.id as string,
      orgId: reg.body.organization.id as string,
      accessToken: login.body.accessToken as string,
    };
  }

  it('uploads valid TXT, detects duplicates, lists, downloads, reprocesses failed doc, and deletes cleanly', async () => {
    const user = await createVerifiedUser('Alice', 'alice@docs.io');
    const authHeaders = {
      Authorization: `Bearer ${user.accessToken}`,
      'X-Organization-Id': user.orgId,
    };

    const payload = Buffer.from('Quarterly security compliance report contents.');
    const up = await request(app)
      .post('/api/v1/documents/upload')
      .set(authHeaders)
      .attach('file', payload, { filename: '../../evil/report.txt', contentType: 'text/plain' });

    expect(up.status).toBe(201);
    expect(up.body.document.originalFilename).toBe('report.txt');
    expect(up.body.document.processingStatus).toBe('QUEUED');
    expect(up.body.document.storageKey).toBeUndefined(); // Never leak raw storageKey
    expect(queue.dispatched).toHaveLength(1);

    const docId = up.body.document.id as string;

    // Duplicate detection (same SHA-256 within org)
    const dup = await request(app)
      .post('/api/v1/documents/upload')
      .set(authHeaders)
      .attach('file', payload, { filename: 'copy.txt', contentType: 'text/plain' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_DOCUMENT');

    // List & status
    const list = await request(app).get('/api/v1/documents').set(authHeaders);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);

    const status = await request(app).get(`/api/v1/documents/${docId}/status`).set(authHeaders);
    expect(status.status).toBe(200);
    expect(status.body.processingStatus).toBe('QUEUED');

    // Download returns stored bytes
    const dl = await request(app).get(`/api/v1/documents/${docId}/download`).set(authHeaders);
    expect(dl.status).toBe(200);
    expect(dl.text).toContain('Quarterly security compliance report');

    // Reprocess blocked while still QUEUED
    const badRetry = await request(app).post(`/api/v1/documents/${docId}/reprocess`).set(authHeaders);
    expect(badRetry.status).toBe(409);

    // Simulate FAILED -> retry succeeds
    harness.raw.documents[0].processingStatus = 'FAILED';
    const retry = await request(app).post(`/api/v1/documents/${docId}/reprocess`).set(authHeaders);
    expect(retry.status).toBe(202);
    expect(retry.body.status).toBe('QUEUED');
    expect(queue.dispatched).toHaveLength(2);

    // Delete removes DB record from active list and deletes storage object
    const storedKey = String(harness.raw.documents[0].storageKey);
    const del = await request(app).delete(`/api/v1/documents/${docId}`).set(authHeaders);
    expect(del.status).toBe(200);
    await expect(storage.getObject(storedKey)).rejects.toThrow();
    const listAfter = await request(app).get('/api/v1/documents').set(authHeaders);
    expect(listAfter.body.data).toHaveLength(0);
  });

  it('rejects unsupported types, spoofed executables, invalid MIME, and oversized files', async () => {
    const user = await createVerifiedUser('Bob', 'bob@docs.io');
    const authHeaders = {
      Authorization: `Bearer ${user.accessToken}`,
      'X-Organization-Id': user.orgId,
    };

    const exe = await request(app)
      .post('/api/v1/documents/upload')
      .set(authHeaders)
      .attach('file', Buffer.from('MZfakeexe'), { filename: 'malware.exe', contentType: 'application/octet-stream' });
    expect(exe.status).toBe(400);
    expect(exe.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');

    const spoofed = await request(app)
      .post('/api/v1/documents/upload')
      .set(authHeaders)
      .attach('file', Buffer.from('MZ\x90\x00spoofed'), { filename: 'invoice.txt', contentType: 'text/plain' });
    expect(spoofed.status).toBe(400);
    expect(spoofed.body.error.code).toBe('EXECUTABLE_BLOCKED');

    const fakePdf = await request(app)
      .post('/api/v1/documents/upload')
      .set(authHeaders)
      .attach('file', Buffer.from('not really a pdf'), { filename: 'fake.pdf', contentType: 'application/pdf' });
    expect(fakePdf.status).toBe(400);
    expect(fakePdf.body.error.code).toBe('INVALID_FILE_CONTENT');

    const badMime = await request(app)
      .post('/api/v1/documents/upload')
      .set(authHeaders)
      .attach('file', Buffer.from('hello'), { filename: 'note.txt', contentType: 'image/png' });
    expect(badMime.status).toBe(400);
    expect(badMime.body.error.code).toBe('INVALID_MIME_TYPE');

    const big = Buffer.alloc(1024 * 1024 + 50, 'a');
    const oversized = await request(app)
      .post('/api/v1/documents/upload')
      .set(authHeaders)
      .attach('file', big, { filename: 'huge.txt', contentType: 'text/plain' });
    expect(oversized.status).toBe(413);
    expect(oversized.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('blocks path traversal in local storage, enforces RBAC, and prevents cross-tenant access', async () => {
    await expect(storage.getObject('../outside.txt')).rejects.toThrow();

    const orgA = await createVerifiedUser('Alice', 'alice@a.io');
    const orgB = await createVerifiedUser('Bob', 'bob@b.io');

    // Unauthenticated rejected
    const unauth = await request(app).get('/api/v1/documents');
    expect(unauth.status).toBe(401);

    // Upload into Org A
    const upA = await request(app)
      .post('/api/v1/documents/upload')
      .set({ Authorization: `Bearer ${orgA.accessToken}`, 'X-Organization-Id': orgA.orgId })
      .attach('file', Buffer.from('Org A confidential policy'), { filename: 'policy.txt', contentType: 'text/plain' });
    expect(upA.status).toBe(201);
    const docIdA = upA.body.document.id as string;

    // Org B cannot read, download, or delete Org A's doc
    const crossRead = await request(app)
      .get(`/api/v1/documents/${docIdA}`)
      .set({ Authorization: `Bearer ${orgB.accessToken}`, 'X-Organization-Id': orgB.orgId });
    expect(crossRead.status).toBe(404);

    const crossOrgHeader = await request(app)
      .get(`/api/v1/documents/${docIdA}`)
      .set({ Authorization: `Bearer ${orgB.accessToken}`, 'X-Organization-Id': orgA.orgId });
    expect(crossOrgHeader.status).toBe(403);

    // VIEWER cannot upload or delete
    const viewerRole = harness.raw.roles.find((r) => r.name === 'VIEWER')!;
    harness.raw.members.find((m) => m.userId === orgA.userId)!.roleId = viewerRole.id;

    const viewerUpload = await request(app)
      .post('/api/v1/documents/upload')
      .set({ Authorization: `Bearer ${orgA.accessToken}`, 'X-Organization-Id': orgA.orgId })
      .attach('file', Buffer.from('Viewer attempt'), { filename: 'v.txt', contentType: 'text/plain' });
    expect(viewerUpload.status).toBe(403);

    const viewerDelete = await request(app)
      .delete(`/api/v1/documents/${docIdA}`)
      .set({ Authorization: `Bearer ${orgA.accessToken}`, 'X-Organization-Id': orgA.orgId });
    expect(viewerDelete.status).toBe(403);
  });
});
