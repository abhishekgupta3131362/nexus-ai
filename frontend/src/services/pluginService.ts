import { apiClient } from '@/services/apiClient';
import type {
  PluginAuthType,
  PluginCatalogItem,
  PluginCategory,
  PluginItem,
  PluginTestResult,
  PluginType,
} from '@/types/plugins';

export async function listPlugins(): Promise<PluginItem[]> {
  const { data } = await apiClient.get<{ data: PluginItem[] }>('/plugins');
  return data.data;
}

export async function getPluginCatalog(): Promise<PluginCatalogItem[]> {
  const { data } = await apiClient.get<{ data: PluginCatalogItem[] }>('/plugins/catalog');
  return data.data;
}

export async function createPlugin(payload: {
  name: string;
  slug?: string;
  description: string;
  category: PluginCategory;
  pluginType: PluginType;
  endpointUrl?: string;
  authType: PluginAuthType;
  secretValue?: string;
  capabilities: string[];
  requiresApproval: boolean;
  isEnabled?: boolean;
}): Promise<PluginItem> {
  const { data } = await apiClient.post<PluginItem>('/plugins', payload);
  return data;
}

export async function updatePlugin(
  pluginId: string,
  payload: Partial<{
    name: string;
    description: string;
    category: PluginCategory;
    endpointUrl: string;
    authType: PluginAuthType;
    secretValue: string;
    clearSecret: boolean;
    capabilities: string[];
    requiresApproval: boolean;
    isEnabled: boolean;
  }>,
): Promise<PluginItem> {
  const { data } = await apiClient.patch<PluginItem>(`/plugins/${pluginId}`, payload);
  return data;
}

export async function deletePlugin(pluginId: string): Promise<void> {
  await apiClient.delete(`/plugins/${pluginId}`);
}

export async function testPlugin(pluginId: string): Promise<PluginTestResult> {
  const { data } = await apiClient.post<PluginTestResult>(`/plugins/${pluginId}/test`, {});
  return data;
}
