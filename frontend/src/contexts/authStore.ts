import { create } from 'zustand';
import type { AuthResponse, AuthUser, OrganizationSummary } from '@/types/auth';

interface AuthState {
  // Security: access token is stored strictly in memory (never localStorage).
  // Refresh token lives exclusively in HttpOnly cookies set by the backend.
  accessToken: string | null;
  csrfToken: string | null;
  user: AuthUser | null;
  organizations: OrganizationSummary[];
  activeOrgId: string | null;
  isInitialized: boolean;
  setSession: (payload: AuthResponse) => void;
  setAccessToken: (token: string | null) => void;
  setCsrfToken: (token: string | null) => void;
  setActiveOrgId: (orgId: string | null) => void;
  setInitialized: (initialized: boolean) => void;
  clearSession: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  csrfToken: null,
  user: null,
  organizations: [],
  activeOrgId: null,
  isInitialized: false,
  setSession: (payload) =>
    set((state) => ({
      accessToken: payload.accessToken,
      csrfToken: payload.csrfToken ?? state.csrfToken,
      user: payload.user,
      organizations: payload.organizations,
      activeOrgId:
        state.activeOrgId && payload.organizations.some((o) => o.id === state.activeOrgId)
          ? state.activeOrgId
          : (payload.organizations[0]?.id ?? null),
      isInitialized: true,
    })),
  setAccessToken: (accessToken) => set({ accessToken }),
  setCsrfToken: (csrfToken) => set({ csrfToken }),
  setActiveOrgId: (activeOrgId) => set({ activeOrgId }),
  setInitialized: (isInitialized) => set({ isInitialized }),
  clearSession: () =>
    set({
      accessToken: null,
      user: null,
      organizations: [],
      activeOrgId: null,
      isInitialized: true,
    }),
}));
