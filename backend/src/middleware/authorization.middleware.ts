import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errors.js';
import type { OrganizationService } from '../services/organization.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createAuthorizationMiddleware(organizationService: OrganizationService) {
  /**
   * Resolves organization ID from route param `:orgId` or `X-Organization-Id` header
   * and verifies real membership & permissions in the database.
   * NEVER trusts frontend-supplied role or organization claims.
   */
  async function requireOrganizationMembership(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      if (!req.auth) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }

      const paramOrgId = Array.isArray(req.params.orgId) ? req.params.orgId[0] : req.params.orgId;
      const rawOrgId = (paramOrgId ?? req.header('x-organization-id') ?? '').trim();
      if (!rawOrgId || !UUID_REGEX.test(rawOrgId)) {
        throw new AppError(400, 'INVALID_ORGANIZATION_ID', 'A valid organization ID is required');
      }

      const membership = await organizationService.resolveMembership(req.auth.userId, rawOrgId);
      if (!membership) {
        throw new AppError(403, 'ORGANIZATION_ACCESS_DENIED', 'Access denied to this organization');
      }

      req.auth.organizationId = membership.organizationId;
      req.auth.role = membership.role;
      req.auth.permissions = membership.permissions;
      next();
    } catch (err) {
      next(err);
    }
  }

  function requirePermission(permission: string) {
    return (req: Request, _res: Response, next: NextFunction): void => {
      if (!req.auth) {
        return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
      }
      if (!req.auth.organizationId) {
        return next(new AppError(403, 'ORGANIZATION_CONTEXT_REQUIRED', 'Organization authorization context is missing'));
      }
      if (req.auth.role === 'SUPER_ADMIN' || req.auth.permissions.includes(permission)) {
        return next();
      }
      next(new AppError(403, 'FORBIDDEN', `Missing required permission: ${permission}`));
    };
  }

  function requireRole(allowedRoles: string[]) {
    return (req: Request, _res: Response, next: NextFunction): void => {
      if (!req.auth) {
        return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
      }
      if (!req.auth.role || !allowedRoles.includes(req.auth.role)) {
        return next(new AppError(403, 'INSUFFICIENT_ROLE', 'Insufficient role for this operation'));
      }
      next();
    };
  }

  return { requireOrganizationMembership, requirePermission, requireRole };
}
