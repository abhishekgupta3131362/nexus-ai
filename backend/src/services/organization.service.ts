import type { PrismaClient } from '@prisma/client';
import { AppError } from '../middleware/errors.js';
import type { RequestMeta } from '../types/auth.js';
import { createOrgSlug } from '../utils/crypto.js';
import type { AuditService } from './audit.service.js';

export interface MembershipContext {
  organizationId: string;
  role: string;
  permissions: string[];
}

export class OrganizationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly auditService: AuditService,
  ) {}

  async createOrganizationForUser(userId: string, name: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const ownerRole = await tx.role.findUnique({ where: { name: 'ORGANIZATION_OWNER' } });
      if (!ownerRole) {
        throw new AppError(500, 'ROLE_CONFIG_MISSING', 'ORGANIZATION_OWNER role is not seeded');
      }

      const org = await tx.organization.create({
        data: {
          name,
          slug: createOrgSlug(name),
        },
      });

      await tx.organizationMember.create({
        data: {
          userId,
          organizationId: org.id,
          roleId: ownerRole.id,
        },
      });

      await this.auditService.log(
        {
          userId,
          organizationId: org.id,
          action: 'organization.created',
          resource: `organization:${org.id}`,
          meta,
        },
        tx,
      );

      return org;
    });
  }

  async resolveMembership(userId: string, organizationId: string): Promise<MembershipContext | null> {
    const membership = await this.prisma.organizationMember.findUnique({
      where: {
        userId_organizationId: {
          userId,
          organizationId,
        },
      },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
      },
    });

    if (!membership) return null;

    return {
      organizationId,
      role: membership.role.name,
      permissions: membership.role.permissions.map((rp) => rp.permission.name),
    };
  }

  async getOrganizationById(organizationId: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      include: {
        _count: { select: { members: true } },
      },
    });
    if (!org) {
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
    }
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      memberCount: org._count.members,
      createdAt: org.createdAt,
      updatedAt: org.updatedAt,
    };
  }

  async updateOrganization(organizationId: string, name: string, actorUserId: string, meta: RequestMeta) {
    const updated = await this.prisma.organization.update({
      where: { id: organizationId },
      data: { name },
    });
    await this.auditService.log({
      userId: actorUserId,
      organizationId,
      action: 'organization.updated',
      resource: `organization:${organizationId}`,
      meta,
    });
    return updated;
  }

  async listMembers(organizationId: string) {
    const members = await this.prisma.organizationMember.findMany({
      where: { organizationId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            isActive: true,
            isEmailVerified: true,
          },
        },
        role: {
          select: {
            name: true,
            description: true,
          },
        },
      },
      orderBy: { joinedAt: 'asc' },
    });

    return members.map((m) => ({
      id: m.id,
      user: m.user,
      role: m.role.name,
      joinedAt: m.joinedAt,
    }));
  }
}
