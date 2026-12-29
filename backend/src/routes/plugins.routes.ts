import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { AppError } from '../middleware/errors.js';
import type { AuditService } from '../services/audit.service.js';
import type { CacheService } from '../services/cache.service.js';

const PLUGIN_CATEGORIES = ['built-in', 'search', 'productivity', 'developer', 'analytics', 'communication', 'custom'] as const;
const PLUGIN_TYPES = ['BUILTIN', 'OPENAPI_HTTP', 'MCP_SERVER', 'WEBHOOK'] as const;
const AUTH_TYPES = ['NONE', 'API_KEY_HEADER', 'BEARER'] as const;

export const PLUGIN_CATALOG = [
  {
    slug: 'nexus-document-rag',
    name: 'Knowledge Base RAG',
    description: 'Hybrid pgvector + full-text document search with strict [n] source citations.',
    category: 'built-in',
    pluginType: 'BUILTIN',
    capabilities: ['document_search', 'citation_verification'],
    requiresApproval: false,
    isVerified: true,
    availability: 'live',
  },
  {
    slug: 'nexus-safe-calculator',
    name: 'Safe AST Calculator',
    description: 'Verified Python AST arithmetic evaluation for financial & numeric reasoning.',
    category: 'analytics',
    pluginType: 'BUILTIN',
    capabilities: ['safe_calculator'],
    requiresApproval: false,
    isVerified: true,
    availability: 'live',
  },
  {
    slug: 'nexus-vision-ocr',
    name: 'Vision OCR & Image Reader',
    description: 'Extract text and insights from PNG, JPG, and WEBP uploads via Gemini Vision.',
    category: 'productivity',
    pluginType: 'BUILTIN',
    capabilities: ['image_ocr', 'document_extract'],
    requiresApproval: false,
    isVerified: true,
    availability: 'live',
  },
  {
    slug: 'web-search',
    name: 'Web Search Connector',
    description: 'Connect a custom HTTPS search API (Tavily, Serper, Brave, or internal proxy).',
    category: 'search',
    pluginType: 'OPENAPI_HTTP',
    capabilities: ['web_search'],
    requiresApproval: false,
    isVerified: false,
    availability: 'custom_endpoint',
  },
  {
    slug: 'github-connector',
    name: 'GitHub',
    description: 'Register GitHub API / MCP endpoint for issues, PR reviews, and repo search (HITL-gated).',
    category: 'developer',
    pluginType: 'MCP_SERVER',
    capabilities: ['github_read', 'github_create_issue'],
    requiresApproval: true,
    isVerified: false,
    availability: 'custom_endpoint',
  },
  {
    slug: 'slack-webhook',
    name: 'Slack Notifications',
    description: 'Send summaries and approval alerts via a Slack incoming webhook (HITL-gated).',
    category: 'communication',
    pluginType: 'WEBHOOK',
    capabilities: ['slack_notify'],
    requiresApproval: true,
    isVerified: false,
    availability: 'custom_endpoint',
  },
  {
    slug: 'notion-mcp',
    name: 'Notion Knowledge Sync',
    description: 'Connect a Notion MCP Server endpoint to query team wikis and databases.',
    category: 'productivity',
    pluginType: 'MCP_SERVER',
    capabilities: ['notion_search', 'notion_read'],
    requiresApproval: false,
    isVerified: false,
    availability: 'custom_endpoint',
  },
  {
    slug: 'gmail-connector',
    name: 'Gmail / Email Drafts',
    description: 'Configure an email integration endpoint strictly protected by human approval gates.',
    category: 'communication',
    pluginType: 'OPENAPI_HTTP',
    capabilities: ['email_draft', 'email_send'],
    requiresApproval: true,
    isVerified: false,
    availability: 'custom_endpoint',
  },
  {
    slug: 'google-calendar',
    name: 'Google Calendar',
    description: 'Register calendar scheduling integration behind Human-in-the-Loop approval.',
    category: 'productivity',
    pluginType: 'OPENAPI_HTTP',
    capabilities: ['calendar_read', 'calendar_create'],
    requiresApproval: true,
    isVerified: false,
    availability: 'custom_endpoint',
  },
] as const;

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Validates custom connector endpoints strictly to HTTPS and blocks
 * loopback/private/link-local/cloud-metadata hosts to prevent SSRF.
 */
export function validateSafeHttpsUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(400, 'INVALID_ENDPOINT_URL', 'Endpoint URL must be a valid URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new AppError(400, 'INSECURE_ENDPOINT_URL', 'Custom plugin endpoints must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  const blockedHosts = ['localhost', '0.0.0.0', '::1', 'metadata.google.internal'];
  if (blockedHosts.includes(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new AppError(400, 'BLOCKED_ENDPOINT_HOST', 'Private or loopback endpoint hosts are not allowed.');
  }
  if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw new AppError(400, 'BLOCKED_ENDPOINT_IP', 'Private or metadata IP ranges are not allowed.');
  }
  return parsed.toString();
}

function getEncryptionKey(): Buffer {
  return crypto.createHash('sha256').update(getEnv().JWT_SECRET).digest();
}

function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function serializePlugin(p: {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  description: string;
  category: string;
  pluginType: string;
  endpointUrl: string | null;
  authType: string;
  secretHint: string | null;
  encryptedSecret: string | null;
  capabilities: string[];
  requiresApproval: boolean;
  isEnabled: boolean;
  isVerified: boolean;
  configJson: unknown;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: p.id,
    organizationId: p.organizationId,
    name: p.name,
    slug: p.slug,
    description: p.description,
    category: p.category,
    pluginType: p.pluginType,
    endpointUrl: p.endpointUrl,
    authType: p.authType,
    hasSecret: Boolean(p.encryptedSecret),
    secretHint: p.secretHint,
    capabilities: p.capabilities,
    requiresApproval: p.requiresApproval,
    isEnabled: p.isEnabled,
    isVerified: p.isVerified,
    configJson: p.configJson,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

const createPluginSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(1000).default(''),
  category: z.enum(PLUGIN_CATEGORIES).default('custom'),
  pluginType: z.enum(PLUGIN_TYPES).default('OPENAPI_HTTP'),
  endpointUrl: z.string().trim().max(500).optional().or(z.literal('')),
  authType: z.enum(AUTH_TYPES).default('NONE'),
  secretValue: z.string().trim().max(500).optional().or(z.literal('')),
  capabilities: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
  requiresApproval: z.boolean().default(true),
  isEnabled: z.boolean().default(true),
  configJson: z.record(z.string(), z.unknown()).default({}),
});

const updatePluginSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(1000).optional(),
  category: z.enum(PLUGIN_CATEGORIES).optional(),
  endpointUrl: z.string().trim().max(500).optional().or(z.literal('')),
  authType: z.enum(AUTH_TYPES).optional(),
  secretValue: z.string().trim().max(500).optional(),
  clearSecret: z.boolean().optional(),
  capabilities: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  requiresApproval: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
  configJson: z.record(z.string(), z.unknown()).optional(),
});

export function createPluginsRouter(
  prisma: PrismaClient,
  auditService: AuditService,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
  cache?: CacheService,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationMembership);

  router.get('/catalog', requirePermission('agent:execute'), (_req, res) => {
    res.json({ data: PLUGIN_CATALOG });
  });

  router.get('/', requirePermission('agent:execute'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      const cacheKey = `plugins:${orgId}`;
      if (cache) {
        const hit = await cache.getJson<{ data: unknown[] }>(cacheKey);
        if (hit.hit) {
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('X-Cache-Store', hit.store);
          res.json(hit.value);
          return;
        }
      }

      let plugins = await prisma.plugin.findMany({
        where: { organizationId: orgId },
        orderBy: [{ isVerified: 'desc' }, { createdAt: 'asc' }],
      });

      if (plugins.length === 0) {
        const builtIns = PLUGIN_CATALOG.filter((item) => item.pluginType === 'BUILTIN');
        await prisma.plugin.createMany({
          data: builtIns.map((b) => ({
            organizationId: orgId,
            createdBy: req.auth!.userId,
            name: b.name,
            slug: b.slug,
            description: b.description,
            category: b.category,
            pluginType: b.pluginType,
            authType: 'NONE',
            capabilities: [...b.capabilities],
            requiresApproval: b.requiresApproval,
            isEnabled: true,
            isVerified: true,
            configJson: {},
          })),
          skipDuplicates: true,
        });
        plugins = await prisma.plugin.findMany({
          where: { organizationId: orgId },
          orderBy: [{ isVerified: 'desc' }, { createdAt: 'asc' }],
        });
      }

      const payload = { data: plugins.map(serializePlugin) };
      if (cache) {
        await cache.setJson(cacheKey, payload, 120);
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', cache.storeMode);
      }
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requirePermission('agent:create'), async (req, res, next) => {
    try {
      const parsed = createPluginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid plugin configuration', parsed.error.flatten());
      }
      const orgId = req.auth!.organizationId!;
      const rawSlug = slugify(parsed.data.slug || parsed.data.name);
      if (!rawSlug) {
        throw new AppError(400, 'INVALID_SLUG', 'Plugin name must include alphanumeric characters.');
      }

      const existing = await prisma.plugin.findFirst({
        where: { organizationId: orgId, slug: rawSlug },
        select: { id: true },
      });
      if (existing) {
        throw new AppError(409, 'PLUGIN_EXISTS', `A plugin with slug '${rawSlug}' is already installed.`);
      }

      const endpointUrl =
        parsed.data.endpointUrl && parsed.data.endpointUrl.length > 0
          ? validateSafeHttpsUrl(parsed.data.endpointUrl)
          : null;

      const secretRaw = parsed.data.secretValue?.trim() || '';
      const encryptedSecret = secretRaw ? encryptSecret(secretRaw) : null;
      const secretHint = secretRaw ? `••••${secretRaw.slice(-4)}` : null;

      const catalogMatch = PLUGIN_CATALOG.find((c) => c.slug === rawSlug);
      const isVerified = Boolean(catalogMatch?.pluginType === 'BUILTIN' && parsed.data.pluginType === 'BUILTIN');

      const created = await prisma.plugin.create({
        data: {
          organizationId: orgId,
          createdBy: req.auth!.userId,
          name: parsed.data.name,
          slug: rawSlug,
          description: parsed.data.description,
          category: parsed.data.category,
          pluginType: parsed.data.pluginType,
          endpointUrl,
          authType: parsed.data.authType,
          secretHint,
          encryptedSecret,
          capabilities: parsed.data.capabilities,
          requiresApproval: parsed.data.requiresApproval,
          isEnabled: parsed.data.isEnabled,
          isVerified,
          configJson: parsed.data.configJson as object,
        },
      });

      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: 'plugin.installed',
        resource: `plugin:${created.id}`,
      });
      if (cache) await cache.del(`plugins:${orgId}`);

      res.status(201).json(serializePlugin(created));
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:pluginId', requirePermission('agent:create'), async (req, res, next) => {
    try {
      const parsed = updatePluginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid plugin update payload', parsed.error.flatten());
      }
      const orgId = req.auth!.organizationId!;
      const pluginId = String(req.params.pluginId);
      const existing = await prisma.plugin.findFirst({
        where: { id: pluginId, organizationId: orgId },
      });
      if (!existing) {
        throw new AppError(404, 'PLUGIN_NOT_FOUND', 'Plugin not found');
      }

      const data: Record<string, unknown> = {};
      if (parsed.data.name !== undefined) data.name = parsed.data.name;
      if (parsed.data.description !== undefined) data.description = parsed.data.description;
      if (parsed.data.category !== undefined) data.category = parsed.data.category;
      if (parsed.data.authType !== undefined) data.authType = parsed.data.authType;
      if (parsed.data.capabilities !== undefined) data.capabilities = parsed.data.capabilities;
      if (parsed.data.requiresApproval !== undefined) data.requiresApproval = parsed.data.requiresApproval;
      if (parsed.data.isEnabled !== undefined) data.isEnabled = parsed.data.isEnabled;
      if (parsed.data.configJson !== undefined) data.configJson = parsed.data.configJson;
      if (parsed.data.endpointUrl !== undefined) {
        data.endpointUrl = parsed.data.endpointUrl ? validateSafeHttpsUrl(parsed.data.endpointUrl) : null;
      }
      if (parsed.data.clearSecret) {
        data.encryptedSecret = null;
        data.secretHint = null;
      } else if (parsed.data.secretValue && parsed.data.secretValue.trim().length > 0) {
        const s = parsed.data.secretValue.trim();
        data.encryptedSecret = encryptSecret(s);
        data.secretHint = `••••${s.slice(-4)}`;
      }

      const updated = await prisma.plugin.update({
        where: { id: existing.id },
        data,
      });

      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: 'plugin.updated',
        resource: `plugin:${existing.id}`,
      });
      if (cache) await cache.del(`plugins:${orgId}`);

      res.json(serializePlugin(updated));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:pluginId', requirePermission('agent:create'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      const pluginId = String(req.params.pluginId);
      const deleted = await prisma.plugin.deleteMany({
        where: { id: pluginId, organizationId: orgId },
      });
      if (deleted.count === 0) {
        throw new AppError(404, 'PLUGIN_NOT_FOUND', 'Plugin not found');
      }
      await auditService.log({
        userId: req.auth!.userId,
        organizationId: orgId,
        action: 'plugin.removed',
        resource: `plugin:${pluginId}`,
      });
      if (cache) await cache.del(`plugins:${orgId}`);
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:pluginId/test', requirePermission('agent:create'), async (req, res, next) => {
    try {
      const orgId = req.auth!.organizationId!;
      const pluginId = String(req.params.pluginId);
      const plugin = await prisma.plugin.findFirst({
        where: { id: pluginId, organizationId: orgId },
      });
      if (!plugin) {
        throw new AppError(404, 'PLUGIN_NOT_FOUND', 'Plugin not found');
      }
      if (plugin.pluginType === 'BUILTIN') {
        res.json({ ok: true, mode: 'builtin', message: `${plugin.name} is active and ready inside NEXUS AI.` });
        return;
      }
      if (!plugin.endpointUrl) {
        res.json({
          ok: false,
          mode: 'unconfigured',
          message: 'No HTTPS endpoint URL configured yet. Edit this plugin to add your connector URL.',
        });
        return;
      }
      const safeUrl = validateSafeHttpsUrl(plugin.endpointUrl);
      const started = performance.now();
      try {
        const probe = await fetch(safeUrl, {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.timeout(4000),
        });
        const latencyMs = Math.round(performance.now() - started);
        res.json({
          ok: probe.status < 500,
          mode: 'http_reachability',
          httpStatus: probe.status,
          latencyMs,
          message: `Endpoint responded with HTTP ${probe.status} (${latencyMs} ms).`,
        });
      } catch {
        res.json({
          ok: false,
          mode: 'http_reachability',
          message: 'Endpoint could not be reached within 4 seconds.',
        });
      }
    } catch (err) {
      next(err);
    }
  });

  return router;
}
