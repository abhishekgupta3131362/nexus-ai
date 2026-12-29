export interface ChatMetaState {
  pinnedIds: string[];
  folderMap: Record<string, string>; // conversationId -> folderName
  folders: string[];
}

const DEFAULT_FOLDERS = ['Work', 'Study', 'Coding', 'Projects'];

function storageKey(orgId: string | null, userId: string | null): string {
  return `rockai_chat_meta:${orgId ?? 'default'}:${userId ?? 'anon'}`;
}

export function loadChatMeta(orgId: string | null, userId: string | null): ChatMetaState {
  try {
    const raw = localStorage.getItem(storageKey(orgId, userId));
    if (!raw) return { pinnedIds: [], folderMap: {}, folders: [...DEFAULT_FOLDERS] };
    const parsed = JSON.parse(raw) as Partial<ChatMetaState>;
    return {
      pinnedIds: Array.isArray(parsed.pinnedIds) ? parsed.pinnedIds : [],
      folderMap: parsed.folderMap && typeof parsed.folderMap === 'object' ? parsed.folderMap : {},
      folders: Array.isArray(parsed.folders) && parsed.folders.length > 0 ? parsed.folders : [...DEFAULT_FOLDERS],
    };
  } catch {
    return { pinnedIds: [], folderMap: {}, folders: [...DEFAULT_FOLDERS] };
  }
}

export function saveChatMeta(orgId: string | null, userId: string | null, state: ChatMetaState): void {
  try {
    localStorage.setItem(storageKey(orgId, userId), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function exportConversationAsJson(
  title: string,
  messages: Array<{ role: string; content: string; modelName?: string | null; modelProvider?: string | null }>,
): void {
  const payload = {
    title,
    exportedAt: new Date().toISOString(),
    app: 'RockAI',
    messages: messages.map((m, idx) => ({
      index: idx + 1,
      role: m.role,
      provider: m.modelProvider ?? undefined,
      model: m.modelName ?? undefined,
      content: m.content,
    })),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'rockai-chat';
  triggerDownload(blob, `${slug}.json`);
}

export function exportConversationAsMarkdown(
  title: string,
  messages: Array<{ role: string; content: string; modelName?: string | null }>,
): void {
  const lines = [
    `# ${title}`,
    '',
    `*Exported from RockAI on ${new Date().toLocaleString()}*`,
    '',
    '---',
    '',
  ];
  for (const m of messages) {
    lines.push(m.role === 'USER' ? '## User' : `## RockAI${m.modelName ? ` (${m.modelName})` : ''}`);
    lines.push('');
    lines.push(m.content);
    lines.push('');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'rockai-chat';
  triggerDownload(blob, `${slug}.md`);
}

export function conversationToMarkdown(
  messages: Array<{ role: string; content: string; modelName?: string | null }>,
): string {
  return messages
    .map((m) =>
      m.role === 'USER'
        ? `## User\n${m.content}`
        : `## RockAI${m.modelName ? ` (${m.modelName})` : ''}\n${m.content}`,
    )
    .join('\n\n---\n\n');
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}
