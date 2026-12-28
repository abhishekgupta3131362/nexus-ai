import { Router, type RequestHandler } from 'express';
import { AppError } from '../middleware/errors.js';
import type { OrganizationService } from '../services/organization.service.js';
import type { UserService } from '../services/user.service.js';
import {
  createOrganizationSchema,
  updateOrganizationSchema,
} from '../validators/auth.validators.js';

export function createOrganizationsRouter(
  organizationService: OrganizationService,
  userService: UserService,
  authenticate: RequestHandler,
  requireOrganizationMembership: RequestHandler,
  requirePermission: (permission: string) => RequestHandler,
): Router {
  const router = Router();

  router.use(authenticate);

  router.get('/', async (req, res, next) => {
    try {
      const organizations = await userService.getUserOrganizations(req.auth!.userId);
      res.json({ data: organizations });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = createOrganizationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid organization name', parsed.error.flatten());
      }
      const org = await organizationService.createOrganizationForUser(
        req.auth!.userId,
        parsed.data.name,
        {
          ipAddress: req.ip ?? null,
          userAgent: req.header('user-agent') ?? null,
        },
      );
      res.status(201).json(org);
    } catch (err) {
      next(err);
    }
  });

  // Multi-tenant & RBAC protected organization routes
  router.get(
    '/:orgId',
    requireOrganizationMembership,
    requirePermission('organization:read'),
    async (req, res, next) => {
      try {
        const org = await organizationService.getOrganizationById(req.auth!.organizationId!);
        res.json({
          organization: org,
          role: req.auth!.role,
          permissions: req.auth!.permissions,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/:orgId',
    requireOrganizationMembership,
    requirePermission('organization:update'),
    async (req, res, next) => {
      try {
        const parsed = updateOrganizationSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid organization payload', parsed.error.flatten());
        }
        const updated = await organizationService.updateOrganization(
          req.auth!.organizationId!,
          parsed.data.name,
          req.auth!.userId,
          {
            ipAddress: req.ip ?? null,
            userAgent: req.header('user-agent') ?? null,
          },
        );
        res.json(updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:orgId/members',
    requireOrganizationMembership,
    requirePermission('organization:read'),
    async (req, res, next) => {
      try {
        const members = await organizationService.listMembers(req.auth!.organizationId!);
        res.json({ data: members });
      } catch (err) {
        next(err);
      }
    },
  );

  // Scoped permission verification routes (real RBAC enforcement checkpoints for Phase 4+)
  router.get(
    '/:orgId/documents',
    requireOrganizationMembership,
    requirePermission('document:read'),
    (req, res) => {
      res.json({
        organizationId: req.auth!.organizationId,
        permissionVerified: 'document:read',
        data: [],
      });
    },
  );

  router.post(
    '/:orgId/documents',
    requireOrganizationMembership,
    requirePermission('document:create'),
    (req, res) => {
      res.status(200).json({
        organizationId: req.auth!.organizationId,
        permissionVerified: 'document:create',
        message: 'Authorized for document creation (ingestion pipeline scheduled for Phase 4).',
      });
    },
  );

  return router;
}
