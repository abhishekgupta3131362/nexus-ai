import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from '@/contexts/authStore';
import type { AuthResponse } from '@/types/auth';
import { envConfig } from '@/utils/env';

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export const apiClient = axios.create({
  baseURL: envConfig.apiBaseUrl,
  timeout: 10_000,
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true,
});

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const { accessToken, csrfToken, activeOrgId } = useAuthStore.getState();
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  if (activeOrgId) {
    config.headers['X-Organization-Id'] = activeOrgId;
  }
  const effectiveCsrf = csrfToken ?? readCookie('nexus_csrf');
  if (effectiveCsrf) {
    config.headers['X-CSRF-Token'] = effectiveCsrf;
  }
  return config;
});

export function readJwtExpMs(token: string | null): number | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: number };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function isAccessTokenExpiringSoon(token: string | null, bufferSeconds = 60): boolean {
  const expMs = readJwtExpMs(token);
  if (!expMs) return false;
  return Date.now() + bufferSeconds * 1000 >= expMs;
}

let refreshPromise: Promise<string | null> | null = null;

async function performTokenRefresh(): Promise<string | null> {
  try {
    const csrf = useAuthStore.getState().csrfToken ?? readCookie('nexus_csrf');
    const { data } = await axios.post<AuthResponse>(
      `${envConfig.apiBaseUrl}/auth/refresh`,
      {},
      {
        withCredentials: true,
        timeout: 15_000,
        headers: csrf ? { 'X-CSRF-Token': csrf } : undefined,
      },
    );
    useAuthStore.getState().setSession(data);
    return data.accessToken;
  } catch (err) {
    // Only clear session when backend explicitly rejects the refresh token (401/403).
    // Transient network drops or Render cold starts must NOT log the user out!
    const status = err instanceof AxiosError ? err.response?.status : undefined;
    if (status === 401 || status === 403) {
      useAuthStore.getState().clearSession();
    }
    return null;
  }
}

/**
 * Shared single-flight refresh mutex used by Axios, SSE chat streams,
 * agent streams, and proactive background refresh — prevents double-rotation.
 */
export function refreshAccessTokenSingleFlight(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = performTokenRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const { accessToken, activeOrgId, csrfToken } = useAuthStore.getState();
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (activeOrgId) headers['X-Organization-Id'] = activeOrgId;
  const effectiveCsrf = csrfToken ?? readCookie('nexus_csrf');
  if (effectiveCsrf) headers['X-CSRF-Token'] = effectiveCsrf;
  return headers;
}

/**
 * Authenticated fetch wrapper for SSE streams: proactively refreshes expiring
 * access tokens and transparently retries once on HTTP 401 TOKEN_EXPIRED.
 */
export async function authenticatedFetch(
  url: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
): Promise<Response> {
  const current = useAuthStore.getState().accessToken;
  if (current && isAccessTokenExpiringSoon(current, 45)) {
    await refreshAccessTokenSingleFlight();
  }

  let response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: buildAuthHeaders(init.headers),
  });

  if (response.status === 401) {
    const newToken = await refreshAccessTokenSingleFlight();
    if (newToken) {
      response = await fetch(url, {
        ...init,
        credentials: 'include',
        headers: buildAuthHeaders(init.headers),
      });
    }
  }

  return response;
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const isAuthRoute = original?.url?.includes('/auth/login') || original?.url?.includes('/auth/refresh');

    if (error.response?.status === 401 && original && !original._retry && !isAuthRoute) {
      original._retry = true;
      const newToken = await refreshAccessTokenSingleFlight();
      if (newToken) {
        original.headers.Authorization = `Bearer ${newToken}`;
        return apiClient(original);
      }
    }
    return Promise.reject(error);
  },
);
