import type { PrismaClient, User } from '@prisma/client';
import { AppError } from '../middleware/errors.js';
import type { OrganizationSummary, SafeUser } from '../types/auth.js';

export function toSafeUser(user: Pick<User, 'id' | 'name' | 'email' | 'isEmailVerified' | 'isActive' | 'createdAt' | 'updatedAt'>): SafeUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isEmailVerified: user.isEmailVerified,
    isActive: user.isActive,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export class UserService {
  constructor(private readonly prisma: PrismaClient) {}

  async getSafeUserById(userId: string): Promise<SafeUser> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }
    return toSafeUser(user);
  }

  async updateProfile(userId: string, name: string): Promise<SafeUser> {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { name },
    });
    return toSafeUser(updated);
  }

  async getUserOrganizations(userId: string): Promise<OrganizationSummary[]> {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId },
      include: {
        organization: true,
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
      },
      orderBy: { joinedAt: 'asc' },
    });

    return memberships.map((m) => ({
      id: m.organization.id,
      name: m.organization.name,
      slug: m.organization.slug,
      role: m.role.name,
      permissions: m.role.permissions.map((rp) => rp.permission.name),
      joinedAt: m.joinedAt,
    }));
  }
}
