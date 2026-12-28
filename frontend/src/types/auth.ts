export interface AuthUser {
  id: string;
  name: string;
  email: string;
  isEmailVerified: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  role: string;
  permissions: string[];
  joinedAt: string;
}

export interface AuthResponse {
  accessToken: string;
  accessTokenExpiresIn: string;
  csrfToken?: string;
  user: AuthUser;
  organizations: OrganizationSummary[];
}

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    requestId?: string;
  };
}
