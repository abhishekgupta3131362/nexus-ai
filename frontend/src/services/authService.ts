import { AxiosError } from 'axios';
import { apiClient } from '@/services/apiClient';
import type { ApiErrorBody, AuthResponse } from '@/types/auth';

export function extractApiError(err: unknown, fallback = 'Something went wrong'): string {
  if (err instanceof AxiosError) {
    const data = err.response?.data as ApiErrorBody | undefined;
    return data?.error?.message ?? fallback;
  }
  return err instanceof Error ? err.message : fallback;
}

export async function registerUser(payload: {
  name: string;
  email: string;
  password: string;
  organizationName?: string;
}): Promise<{ message: string }> {
  const { data } = await apiClient.post<{ message: string }>('/auth/register', payload);
  return data;
}

export async function loginUser(payload: { email: string; password: string }): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>('/auth/login', payload);
  return data;
}

export async function logoutUser(): Promise<void> {
  await apiClient.post('/auth/logout', {});
}

export async function verifyEmailToken(token: string): Promise<{ message: string }> {
  const { data } = await apiClient.post<{ message: string }>('/auth/verify-email', { token });
  return data;
}

export async function resendVerificationEmail(email: string): Promise<{ message: string }> {
  const { data } = await apiClient.post<{ message: string }>('/auth/resend-verification', { email });
  return data;
}

export async function requestPasswordReset(email: string): Promise<{ message: string }> {
  const { data } = await apiClient.post<{ message: string }>('/auth/forgot-password', { email });
  return data;
}

export async function resetUserPassword(payload: {
  token: string;
  newPassword: string;
}): Promise<{ message: string }> {
  const { data } = await apiClient.post<{ message: string }>('/auth/reset-password', payload);
  return data;
}

export async function refreshSession(): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>('/auth/refresh', {});
  return data;
}
