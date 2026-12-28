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

let refreshPromise: Promise<string | null> | null = null;

async function performTokenRefresh(): Promise<string | null> {
  try {
    const csrf = useAuthStore.getState().csrfToken ?? readCookie('nexus_csrf');
    const { data } = await axios.post<AuthResponse>(
      `${envConfig.apiBaseUrl}/auth/refresh`,
      {},
      {
        withCredentials: true,
        headers: csrf ? { 'X-CSRF-Token': csrf } : undefined,
      },
    );
    useAuthStore.getState().setSession(data);
    return data.accessToken;
  } catch {
    useAuthStore.getState().clearSession();
    return null;
  }
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const isAuthRoute = original?.url?.includes('/auth/login') || original?.url?.includes('/auth/refresh');

    if (error.response?.status === 401 && original && !original._retry && !isAuthRoute) {
      original._retry = true;
      if (!refreshPromise) {
        refreshPromise = performTokenRefresh().finally(() => {
          refreshPromise = null;
        });
      }
      const newToken = await refreshPromise;
      if (newToken) {
        original.headers.Authorization = `Bearer ${newToken}`;
        return apiClient(original);
      }
    }
    return Promise.reject(error);
  },
);
