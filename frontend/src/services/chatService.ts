import { useAuthStore } from '@/contexts/authStore';
import { apiClient } from '@/services/apiClient';
import type { ChatMessageItem, ConversationItem, MessageCitationItem } from '@/types/chat';
import { envConfig } from '@/utils/env';

export async function listConversations(): Promise<ConversationItem[]> {
  const { data } = await apiClient.get<{ data: ConversationItem[] }>('/conversations');
  return data.data;
}

export async function createConversation(title?: string): Promise<ConversationItem> {
  const { data } = await apiClient.post<ConversationItem>('/conversations', title ? { title } : {});
  return data;
}

export async function renameConversation(id: string, title: string): Promise<ConversationItem> {
  const { data } = await apiClient.patch<ConversationItem>(`/conversations/${id}`, { title });
  return data;
}

export async function deleteConversation(id: string): Promise<void> {
  await apiClient.delete(`/conversations/${id}`);
}

export async function fetchMessages(conversationId: string): Promise<ChatMessageItem[]> {
  const { data } = await apiClient.get<{ data: ChatMessageItem[] }>(
    `/conversations/${conversationId}/messages`,
  );
  return data.data;
}

export interface ChatProviderOption {
  id: 'gemini' | 'groq' | 'grok' | 'openrouter' | 'openai';
  label: string;
  model: string;
  available: boolean;
}

export async function listChatProviders(): Promise<ChatProviderOption[]> {
  const { data } = await apiClient.get<{ data: ChatProviderOption[] }>('/chat/providers');
  return data.data;
}

export async function submitMessageFeedback(messageId: string, score: -1 | 1): Promise<void> {
  await apiClient.post(`/messages/${messageId}/feedback`, { score });
}

export interface StreamHandlers {
  onConversationReady?: (info: { conversationId: string; title: string; messageId: string }) => void;
  onStatus?: (statusText: string) => void;
  onToken: (delta: string) => void;
  onCitation?: (citation: MessageCitationItem) => void;
  onCompleted: (payload: {
    messageId: string;
    content: string;
    citations: MessageCitationItem[];
    rewrittenQuery?: string;
    evidenceStatus?: string;
    model?: string;
    provider?: string;
    usage?: { totalTokens?: number };
    latencyMs?: number;
    firstTokenMs?: number;
  }) => void;
  onError: (message: string) => void;
}

export async function streamChatMessage(
  input: {
    conversationId?: string;
    content: string;
    mode: 'hybrid' | 'semantic' | 'keyword';
    allowGeneralKnowledge: boolean;
    voiceMode?: boolean;
    provider?: 'auto' | 'gemini' | 'groq' | 'grok' | 'openrouter' | 'openai';
    imageDataUrl?: string;
  },
  signal: AbortSignal,
  handlers: StreamHandlers,
): Promise<void> {
  const { accessToken, activeOrgId, csrfToken } = useAuthStore.getState();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (activeOrgId) headers['X-Organization-Id'] = activeOrgId;
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const response = await fetch(`${envConfig.apiBaseUrl}/chat/stream`, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(input),
    signal,
  });

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => 'Stream failed');
    handlers.onError(`Request failed (${response.status}): ${errText.slice(0, 180)}`);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let sawTerminal = false;
  let sawAnyToken = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      const lines = frame.split('\n');
      const eventLine = lines.find((l) => l.startsWith('event:'));
      const dataLine = lines.find((l) => l.startsWith('data:'));
      if (!eventLine || !dataLine) continue;

      const event = eventLine.slice(6).trim();
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (event === 'conversation_ready') {
        handlers.onConversationReady?.({
          conversationId: String(payload.conversationId),
          title: String(payload.title ?? 'Conversation'),
          messageId: String(payload.messageId),
        });
      } else if (event === 'status' && typeof payload.message === 'string') {
        handlers.onStatus?.(payload.message);
      } else if (event === 'retrieval_started') {
        handlers.onStatus?.('Searching knowledge base…');
      } else if (event === 'retrieval_completed') {
        const count = Number(payload.retrievedCount ?? 0);
        handlers.onStatus?.(
          count > 0 ? `Found ${count} source passage(s). Generating…` : 'Generating response…',
        );
      } else if (event === 'token' && typeof payload.delta === 'string') {
        sawAnyToken = true;
        handlers.onToken(payload.delta);
      } else if (event === 'citation' && payload.citation) {
        handlers.onCitation?.(payload.citation as MessageCitationItem);
      } else if (event === 'message_completed') {
        sawTerminal = true;
        handlers.onCompleted(payload as unknown as Parameters<StreamHandlers['onCompleted']>[0]);
      } else if (event === 'error') {
        sawTerminal = true;
        handlers.onError(String(payload.message ?? 'AI streaming error'));
      }
    }
  }

  // Never leave UI stuck on "Thinking..." if upstream closed silently without completion/error.
  if (!sawTerminal && !signal.aborted) {
    handlers.onError(
      sawAnyToken
        ? 'Response stopped unexpectedly before finishing. Please try again.'
        : 'AI service did not respond in time (it may be waking up). Please try again in a few seconds.',
    );
  }
}
