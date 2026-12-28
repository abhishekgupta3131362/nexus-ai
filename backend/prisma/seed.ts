import { PrismaClient } from '@prisma/client';

export const ROLES = [
  { name: 'SUPER_ADMIN', description: 'Platform-wide super administrator' },
  { name: 'ORGANIZATION_OWNER', description: 'Full ownership control over an organization' },
  { name: 'ADMIN', description: 'Manage organization members, documents, agents, and workflows' },
  { name: 'MEMBER', description: 'Create/read documents, execute agents and workflows' },
  { name: 'VIEWER', description: 'Read-only access to permitted resources' },
] as const;

export const PERMISSIONS = [
  { name: 'user:read', description: 'Read user profile information' },
  { name: 'user:update', description: 'Update user profile information' },
  { name: 'user:delete', description: 'Delete or deactivate users' },
  { name: 'organization:read', description: 'View organization settings and members' },
  { name: 'organization:update', description: 'Update organization settings and membership' },
  { name: 'organization:delete', description: 'Delete an organization' },
  { name: 'document:create', description: 'Create or upload documents' },
  { name: 'document:read', description: 'Read documents' },
  { name: 'document:update', description: 'Update documents' },
  { name: 'document:delete', description: 'Delete documents' },
  { name: 'document:process', description: 'Trigger or retry document processing jobs' },
  { name: 'document:manage', description: 'Full document management permissions within organization' },
  { name: 'agent:create', description: 'Create or configure AI agents' },
  { name: 'agent:execute', description: 'Execute AI agents' },
  { name: 'agent:approve', description: 'Approve or reject paused high-impact agent actions' },
  { name: 'workflow:create', description: 'Create or configure workflows' },
  { name: 'workflow:execute', description: 'Execute workflows' },
  { name: 'analytics:read', description: 'View analytics and usage metrics' },
] as const;

export const ROLE_PERMISSION_MATRIX: Record<string, string[]> = {
  SUPER_ADMIN: PERMISSIONS.map((p) => p.name),
  ORGANIZATION_OWNER: PERMISSIONS.map((p) => p.name),
  ADMIN: [
    'user:read',
    'user:update',
    'organization:read',
    'organization:update',
    'document:create',
    'document:read',
    'document:update',
    'document:delete',
    'document:process',
    'document:manage',
    'agent:create',
    'agent:execute',
    'agent:approve',
    'workflow:create',
    'workflow:execute',
    'analytics:read',
  ],
  MEMBER: [
    'user:read',
    'organization:read',
    'document:create',
    'document:read',
    'document:update',
    'document:process',
    'agent:execute',
    'workflow:execute',
  ],
  VIEWER: ['user:read', 'organization:read', 'document:read', 'analytics:read'],
};

export async function seedRbac(prisma: PrismaClient): Promise<void> {
  const roleMap = new Map<string, string>();
  for (const role of ROLES) {
    const saved = await prisma.role.upsert({
      where: { name: role.name },
      update: { description: role.description },
      create: role,
    });
    roleMap.set(role.name, saved.id);
  }

  const permMap = new Map<string, string>();
  for (const perm of PERMISSIONS) {
    const saved = await prisma.permission.upsert({
      where: { name: perm.name },
      update: { description: perm.description },
      create: perm,
    });
    permMap.set(perm.name, saved.id);
  }

  for (const [roleName, permNames] of Object.entries(ROLE_PERMISSION_MATRIX)) {
    const roleId = roleMap.get(roleName)!;
    for (const permName of permNames) {
      const permissionId = permMap.get(permName)!;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId, permissionId } },
        update: {},
        create: { roleId, permissionId },
      });
    }
  }
}

const isDirectRun = import.meta.url.endsWith(process.argv[1]?.replace(/\\/g, '/') ?? '');
if (isDirectRun) {
  const prisma = new PrismaClient();
  seedRbac(prisma)
    .then(() => {
      console.log('RBAC roles and permissions seeded.');
    })
    .catch((err) => {
      console.error('Seed error:', err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
