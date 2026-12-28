import { useAuthStore } from '@/contexts/authStore';
import { apiClient } from '@/services/apiClient';
import type {
  AgentApprovalItem,
  AgentExecutionEventItem,
  AgentExecutionItem,
  AgentItem,
} from '@/types/agents';
import { envConfig } from '@/utils/env';

export async function listAgents(): Promise<AgentItem[]> {
  const { data } = await apiClient.get<{ data: AgentItem[] }>('/agents');
  return data.data;
}

export async function createAgent(payload: {
  name: string;
  description: string;
  agentType: string;
  systemPrompt: string;
  modelTier: string;
  allowedTools: string[];
  requireApprovalFor: string[];
  maxSteps: number;
  maxTasks: number;
  timeoutSeconds: number;
}): Promise<AgentItem> {
  const { data } = await apiClient.post<AgentItem>('/agents', payload);
  return data;
}

export async function updateAgent(
  agentId: string,
  payload: Partial<{
    name: string;
    description: string;
    agentType: string;
    systemPrompt: string;
    modelTier: string;
    allowedTools: string[];
    requireApprovalFor: string[];
    status: string;
    maxSteps: number;
    maxTasks: number;
    timeoutSeconds: number;
  }>,
): Promise<AgentItem> {
  const { data } = await apiClient.patch<AgentItem>(`/agents/${agentId}`, payload);
  return data;
}

export async function deleteAgent(agentId: string): Promise<void> {
  await apiClient.delete(`/agents/${agentId}`);
}

export async function executeAgent(agentId: string, goal: string, useLiveRag = true): Promise<AgentExecutionItem> {
  const { data } = await apiClient.post<AgentExecutionItem>(`/agents/${agentId}/execute`, {
    goal,
    useLiveRag,
  });
  return data;
}

export async function listExecutions(status?: string): Promise<AgentExecutionItem[]> {
  const params = status ? { status, limit: 30 } : { limit: 30 };
  const { data } = await apiClient.get<{ data: AgentExecutionItem[] }>('/agent-executions', { params });
  return data.data;
}

export async function getExecutionDetail(executionId: string): Promise<AgentExecutionItem> {
  const { data } = await apiClient.get<AgentExecutionItem>(`/agent-executions/${executionId}`);
  return data;
}

export async function cancelExecution(executionId: string): Promise<void> {
  await apiClient.post(`/agent-executions/${executionId}/cancel`);
}

export async function listApprovals(status?: string): Promise<AgentApprovalItem[]> {
  const params = status ? { status } : undefined;
  const { data } = await apiClient.get<{ data: AgentApprovalItem[] }>('/agent-approvals', { params });
  return data.data;
}

export async function decideApproval(
  approvalId: string,
  decision: 'approve' | 'reject',
  comment?: string,
): Promise<AgentApprovalItem> {
  const { data } = await apiClient.post<AgentApprovalItem>(`/agent-approvals/${approvalId}/${decision}`, {
    comment: comment ?? '',
  });
  return data;
}

export async function streamExecutionEvents(
  executionId: string,
  signal: AbortSignal,
  handlers: {
    onEvent: (event: AgentExecutionEventItem) => void;
    onStatus: (status: { id: string; status: string; currentStep?: string; stepsUsed?: number }) => void;
    onDone: (info: { status?: string }) => void;
    onError: (msg: string) => void;
  },
): Promise<void> {
  const { accessToken, activeOrgId, csrfToken } = useAuthStore.getState();
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (activeOrgId) headers['X-Organization-Id'] = activeOrgId;
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const response = await fetch(`${envConfig.apiBaseUrl}/agent-executions/${executionId}/stream`, {
    method: 'GET',
    headers,
    credentials: 'include',
    signal,
  });

  if (!response.ok || !response.body) {
    handlers.onError(`Event stream unavailable (${response.status})`);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      let eventName = 'message';
      let dataLine = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      try {
        const parsed = JSON.parse(dataLine);
        if (eventName === 'agent_event') handlers.onEvent(parsed as AgentExecutionEventItem);
        else if (eventName === 'status') handlers.onStatus(parsed);
        else if (eventName === 'done') handlers.onDone(parsed);
        else if (eventName === 'error') handlers.onError(parsed.message ?? 'Stream error');
      } catch {
        // ignore malformed chunk
      }
    }
  }
}
