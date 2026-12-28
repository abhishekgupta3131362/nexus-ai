export type RoleName =
  | 'SUPER_ADMIN'
  | 'ORGANIZATION_OWNER'
  | 'ADMIN'
  | 'MEMBER'
  | 'VIEWER';

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  isEmailVerified: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  role: string;
  permissions: string[];
  joinedAt: Date;
}

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  email: string;
  name: string;
  organizationId?: string;
  role?: string;
  permissions: string[];
}

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

/* eslint-disable @typescript-eslint/no-namespace */
declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}
/* eslint-enable @typescript-eslint/no-namespace */
