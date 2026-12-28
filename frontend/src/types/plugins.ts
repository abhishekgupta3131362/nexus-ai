export type PluginCategory =
  | 'built-in'
  | 'search'
  | 'productivity'
  | 'developer'
  | 'analytics'
  | 'communication'
  | 'custom';

export type PluginType = 'BUILTIN' | 'OPENAPI_HTTP' | 'MCP_SERVER' | 'WEBHOOK';
export type PluginAuthType = 'NONE' | 'API_KEY_HEADER' | 'BEARER';

export interface PluginItem {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  description: string;
  category: PluginCategory;
  pluginType: PluginType;
  endpointUrl: string | null;
  authType: PluginAuthType;
  hasSecret: boolean;
  secretHint: string | null;
  capabilities: string[];
  requiresApproval: boolean;
  isEnabled: boolean;
  isVerified: boolean;
  configJson: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface PluginCatalogItem {
  slug: string;
  name: string;
  description: string;
  category: PluginCategory;
  pluginType: PluginType;
  capabilities: string[];
  requiresApproval: boolean;
  isVerified: boolean;
  availability: 'live' | 'custom_endpoint';
}

export interface PluginTestResult {
  ok: boolean;
  mode: string;
  httpStatus?: number;
  latencyMs?: number;
  message: string;
}
