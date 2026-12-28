import { apiClient } from '@/services/apiClient';
import type { HealthResponse } from '@/types/health';

export async function fetchSystemHealth(): Promise<HealthResponse> {
  const { data } = await apiClient.get<HealthResponse>('/health');
  return data;
}
