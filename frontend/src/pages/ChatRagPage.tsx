import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Copy,
  Download,
  Edit2,
  FastForward,
  FileDown,
  FileText,
  FolderPlus,
  GitFork,
  Image as ImageIcon,
  ImagePlus,
  MessageSquarePlus,
  Mic,
  Pin,
  RotateCcw,
  Search,
  Send,
  Share2,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { CouncilCompareCard } from '@/components/CouncilCompareCard';
import { DocumentUploadDropzone } from '@/components/DocumentUploadDropzone';
import { GeneratedImageCard } from '@/components/GeneratedImageCard';
import { GeneratedPdfCard } from '@/components/GeneratedPdfCard';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { useAuthStore } from '@/contexts/authStore';
import { apiClient } from '@/services/apiClient';
import {
  branchConversation,
  deleteConversation,
  fetchMessages,
  listChatProviders,
  listConversations,
  renameConversation,
  runMultiModelCompare,
  shareConversation,
  streamChatMessage,
  submitMessageFeedback,
} from '@/services/chatService';
import {
  detectImagePrompt,
  generateImage,
  listImageProviders,
  type ImageAspectRatio,
  type ImageProviderId,
} from '@/services/imageService';
import type { ChatMessageItem, MessageCitationItem } from '@/types/chat';
import {
  conversationToMarkdown,
  exportConversationAsJson,
  exportConversationAsMarkdown,
  loadChatMeta,
  saveChatMeta,
  type ChatMetaState,
} from '@/utils/chatMetaStore';
import {
  compressImageFile,
  extractImageFilesFromDataTransfer,
  formatBytesCompact,
  type PastedScreenshot,
} from '@/utils/clipboardImage';
import {
  createServerPdfLink,
  detectPdfRequest,
  exportMarkdownWithJsPdf,
  inferPdfTitle,
} from '@/utils/pdfExport';

export function ChatRagPage() {
  const qc = useQueryClient();
  const { user, activeOrgId } = useAuthStore();
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const screenshotInputRef = useRef<HTMLInputElement | null>(null);
  const loadedConvRef = useRef<string | null>(null);

  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<'hybrid' | 'semantic' | 'keyword'>('hybrid');
  const [selectedProvider, setSelectedProvider] = useState<'auto' | 'gemini' | 'groq' | 'grok' | 'nvidia' | 'kimi' | 'openrouter' | 'openai'>('auto');
  const [councilMode, setCouncilMode] = useState(false);
  const [councilCount, setCouncilCount] = useState<2 | 3>(3);
  const [imageMode, setImageMode] = useState(false);
  const imageModeRef = useRef(imageMode);
  imageModeRef.current = imageMode;
  const [imageRatio, setImageRatio] = useState<ImageAspectRatio>('1:1');
  const [selectedImageProvider, setSelectedImageProvider] = useState<ImageProviderId>('auto');
  const [allowGeneral, setAllowGeneral] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<string>('ALL');
  const [newFolderName, setNewFolderName] = useState('');
  const [showFolderInput, setShowFolderInput] = useState(false);
  const [chatMeta, setChatMeta] = useState<ChatMetaState>(() =>
    loadChatMeta(activeOrgId, user?.id ?? null),
  );
  const [shareBanner, setShareBanner] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const [streaming, setStreaming] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [error, setError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedCitation, setSelectedCitation] = useState<MessageCitationItem | null>(null);
  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [pastedShot, setPastedShot] = useState<PastedScreenshot | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  useEffect(() => {
    setChatMeta(loadChatMeta(activeOrgId, user?.id ?? null));
  }, [activeOrgId, user?.id]);

  function updateChatMeta(updater: (prev: ChatMetaState) => ChatMetaState) {
    setChatMeta((prev) => {
      const next = updater(prev);
      saveChatMeta(activeOrgId, user?.id ?? null, next);
      return next;
    });
  }

  async function attachScreenshotFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Only image screenshots (PNG, JPG, WEBP) can be pasted here.');
      return;
    }
    try {
      const shot = await compressImageFile(file);
      setPastedShot(shot);
      setCouncilMode(false);
      setError('');
      setStatusNote(
        imageModeRef.current
          ? `Reference image attached (${formatBytesCompact(shot.sizeBytes)}) — press Send to edit with FLUX.1 Kontext.`
          : `Screenshot attached (${formatBytesCompact(shot.sizeBytes)}) — press Send to analyze.`,
      );
    } catch {
      setError('Could not read pasted image. Try PNG, JPG, or WEBP.');
    }
  }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const images = extractImageFilesFromDataTransfer(e.clipboardData?.items, e.clipboardData?.files);
      if (images.length === 0) return;
      e.preventDefault();
      void attachScreenshotFile(images[0]);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const convsQuery = useQuery({
    queryKey: ['conversations', searchQuery],
    queryFn: () => listConversations(searchQuery),
  });
  const providersQuery = useQuery({
    queryKey: ['chat-providers'],
    queryFn: listChatProviders,
    staleTime: 60_000,
  });
  const imageProvidersQuery = useQuery({
    queryKey: ['image-providers'],
    queryFn: listImageProviders,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!activeConvId) {
      loadedConvRef.current = null;
      setMessages([]);
      return;
    }
    if (streaming || loadedConvRef.current === activeConvId) return;
    loadedConvRef.current = activeConvId;
    fetchMessages(activeConvId)
      .then((data) => setMessages(data))
      .catch(() => setError('Failed to load conversation history.'));
  }, [activeConvId, streaming]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, statusNote]);

  const sortedConversations = useMemo(() => {
    const list = convsQuery.data ?? [];
    const pinnedSet = new Set(chatMeta.pinnedIds);
    const filtered = list.filter((c) => {
      if (folderFilter === 'ALL') return true;
      if (folderFilter === 'PINNED') return pinnedSet.has(c.id);
      if (folderFilter === 'UNFILED') return !chatMeta.folderMap[c.id];
      return chatMeta.folderMap[c.id] === folderFilter;
    });
    return [...filtered].sort((a, b) => Number(pinnedSet.has(b.id)) - Number(pinnedSet.has(a.id)));
  }, [convsQuery.data, chatMeta.pinnedIds, chatMeta.folderMap, folderFilter]);

  const activeConvTitle =
    convsQuery.data?.find((c) => c.id === activeConvId)?.title ?? 'RockAI Conversation';

  function togglePin(convId: string) {
    updateChatMeta((prev) => {
      const exists = prev.pinnedIds.includes(convId);
      return {
        ...prev,
        pinnedIds: exists ? prev.pinnedIds.filter((id) => id !== convId) : [convId, ...prev.pinnedIds],
      };
    });
  }

  function assignFolder(convId: string, folder: string) {
    updateChatMeta((prev) => {
      const nextMap = { ...prev.folderMap };
      if (!folder) delete nextMap[convId];
      else nextMap[convId] = folder;
      return { ...prev, folderMap: nextMap };
    });
  }

  function handleAddFolder(e: FormEvent) {
    e.preventDefault();
    const name = newFolderName.trim().slice(0, 28);
    if (!name) return;
    updateChatMeta((prev) => ({
      ...prev,
      folders: prev.folders.includes(name) ? prev.folders : [...prev.folders, name],
    }));
    setNewFolderName('');
    setShowFolderInput(false);
    setFolderFilter(name);
  }

  async function handleBranch(msg: ChatMessageItem) {
    if (!activeConvId) return;
    try {
      const forked = await branchConversation(
        activeConvId,
        msg.sequenceNumber,
        `Branch • ${activeConvTitle}`.slice(0, 180),
      );
      await qc.invalidateQueries({ queryKey: ['conversations'] });
      loadedConvRef.current = null;
      setActiveConvId(forked.id);
      setStatusNote(`Branched new conversation: "${forked.title}"`);
      setTimeout(() => setStatusNote(''), 2500);
    } catch {
      setError('Could not branch conversation right now.');
    }
  }

  async function handleShare() {
    if (!activeConvId) return;
    try {
      const res = await shareConversation(activeConvId);
      void navigator.clipboard?.writeText(res.shareUrl);
      setShareBanner(res.shareUrl);
    } catch {
      setError('Could not create share link right now.');
    }
  }

  async function sendCouncilPrompt(promptText: string) {
    setError('');
    setInput('');
    setStreaming(true);
    setStatusNote(`Consulting ${councilCount} AI models in parallel + Evaluator…`);
    const tempUserId = `user-${Date.now()}`;
    const tempAssistantId = `asst-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: tempUserId, conversationId: activeConvId ?? '', role: 'USER', content: promptText, status: 'COMPLETED', citations: [] },
      { id: tempAssistantId, conversationId: activeConvId ?? '', role: 'ASSISTANT', content: '', status: 'STREAMING', citations: [] },
    ]);

    try {
      const council = await runMultiModelCompare({
        conversationId: activeConvId ?? undefined,
        content: promptText,
        maxModels: councilCount,
      });
      loadedConvRef.current = council.conversationId;
      if (!activeConvId) setActiveConvId(council.conversationId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempAssistantId
            ? {
                ...m,
                id: council.messageId,
                conversationId: council.conversationId,
                status: 'COMPLETED',
                content: council.evaluation.unifiedAnswer,
                modelProvider: 'council',
                modelName: `multi-model (${council.results.filter((r) => r.content).length})`,
                latencyMs: council.totalLatencyMs,
                council,
              }
            : m,
        ),
      );
      void qc.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err: unknown) {
      const axErr = err as { response?: { data?: { error?: { message?: string } } }; message?: string };
      const msg = axErr.response?.data?.error?.message || axErr.message || 'Multi-model comparison failed.';
      setError(msg);
      setMessages((prev) =>
        prev.map((m) => (m.id === tempAssistantId ? { ...m, status: 'FAILED', content: `⚠️ ${msg}` } : m)),
      );
    } finally {
      setStatusNote('');
      setStreaming(false);
    }
  }

  async function sendImagePrompt(displayText: string, imgPrompt: string, refDataUrl?: string) {
    setError('');
    setInput('');
    if (refDataUrl) setPastedShot(null);
    setStreaming(true);
    setStatusNote(`Generating image for "${imgPrompt}"…`);

    const tempUserId = `user-${Date.now()}`;
    const tempAssistantId = `asst-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: tempUserId,
        conversationId: activeConvId ?? '',
        role: 'USER',
        content: displayText,
        status: 'COMPLETED',
        citations: [],
        ...(refDataUrl ? { attachedImageUrl: refDataUrl } : {}),
      },
      { id: tempAssistantId, conversationId: activeConvId ?? '', role: 'ASSISTANT', content: '', status: 'STREAMING', citations: [] },
    ]);

    try {
      const result = await generateImage({
        prompt: imgPrompt,
        aspectRatio: imageRatio,
        provider: selectedImageProvider,
        ...(refDataUrl ? { imageDataUrl: refDataUrl } : {}),
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempAssistantId
            ? {
                ...m,
                status: 'COMPLETED',
                content: '',
                modelProvider: result.provider,
                modelName: result.model,
                latencyMs: result.latencyMs,
                generatedImage: result,
              }
            : m,
        ),
      );
      setStatusNote('');
      void qc.invalidateQueries({ queryKey: ['image-gallery'] });
    } catch (err: unknown) {
      const axErr = err as { response?: { data?: { error?: { message?: string } } }; message?: string };
      const msg = axErr.response?.data?.error?.message || axErr.message || 'Image generation failed.';
      setError(msg);
      setStatusNote('');
      setMessages((prev) =>
        prev.map((m) => (m.id === tempAssistantId ? { ...m, status: 'FAILED', content: `⚠️ ${msg}` } : m)),
      );
    } finally {
      setStreaming(false);
    }
  }

  async function sendPrompt(question: string, overrideImageUrl?: string) {
    const shotDataUrl = overrideImageUrl ?? pastedShot?.dataUrl;
    const raw = question.trim();
    if ((!raw && !shotDataUrl) || streaming) return;

    const trimmed =
      raw || 'Analyze this screenshot carefully, extract key text or errors, and explain clearly.';

    if (councilMode && !shotDataUrl && !imageMode) {
      await sendCouncilPrompt(trimmed);
      return;
    }

    const hasPriorAssistant = messages.some(
      (m) => m.role === 'ASSISTANT' && !m.generatedImage && !m.generatedPdf && m.content.trim().length > 0,
    );
    const autoPdf = !shotDataUrl ? detectPdfRequest(trimmed, hasPriorAssistant) : null;
    if (autoPdf) {
      setError('');
      setInput('');
      const tempUserId = `user-${Date.now()}`;
      const tempAssistantId = `asst-${Date.now()}`;

      if (autoPdf.mode === 'export_previous') {
        const lastAssistant = [...messages]
          .reverse()
          .find((m) => m.role === 'ASSISTANT' && !m.generatedImage && !m.generatedPdf && m.content.trim());
        if (!lastAssistant) {
          setMessages((prev) => [
            ...prev,
            { id: tempUserId, conversationId: activeConvId ?? '', role: 'USER', content: trimmed, status: 'COMPLETED', citations: [] },
            {
              id: tempAssistantId,
              conversationId: activeConvId ?? '',
              role: 'ASSISTANT',
              content: 'Tell me what topic to put in the PDF — e.g. *"Dandi March notes and give PDF link"*.',
              status: 'COMPLETED',
              citations: [],
            },
          ]);
          return;
        }
        setStreaming(true);
        setStatusNote('Creating direct PDF download link…');
        try {
          const pdfTitle = inferPdfTitle(lastAssistant.content, 'RockAI Notes');
          const builtPdf = await createServerPdfLink({
            title: pdfTitle,
            subtitle: 'Exported from RockAI Chat',
            content: lastAssistant.content,
          });
          setMessages((prev) => [
            ...prev,
            { id: tempUserId, conversationId: activeConvId ?? '', role: 'USER', content: trimmed, status: 'COMPLETED', citations: [] },
            {
              id: tempAssistantId,
              conversationId: activeConvId ?? '',
              role: 'ASSISTANT',
              content: builtPdf.downloadUrl
                ? 'Here is your direct downloadable PDF link:'
                : 'Your PDF is ready — click **Download PDF** below.',
              status: 'COMPLETED',
              modelProvider: builtPdf.engine,
              modelName: 'vector',
              citations: [],
              generatedPdf: builtPdf,
            },
          ]);
        } catch {
          setError('Failed to create PDF link.');
        } finally {
          setStatusNote('');
          setStreaming(false);
        }
        return;
      }

      setStreaming(true);
      setStatusNote('Generating answer & PDF download link…');
      setMessages((prev) => [
        ...prev,
        { id: tempUserId, conversationId: activeConvId ?? '', role: 'USER', content: trimmed, status: 'COMPLETED', citations: [] },
        { id: tempAssistantId, conversationId: activeConvId ?? '', role: 'ASSISTANT', content: '', status: 'STREAMING', citations: [] },
      ]);
      const controller = new AbortController();
      abortRef.current = controller;
      let mdBuffer = '';
      try {
        await streamChatMessage(
          {
            conversationId: activeConvId ?? undefined,
            content: trimmed,
            mode,
            allowGeneralKnowledge: allowGeneral,
            provider: selectedProvider,
          },
          controller.signal,
          {
            onConversationReady: ({ conversationId, messageId }) => {
              loadedConvRef.current = conversationId;
              if (!activeConvId) setActiveConvId(conversationId);
              setMessages((prev) => prev.map((m) => (m.id === tempAssistantId ? { ...m, id: messageId, conversationId } : m)));
            },
            onStatus: (text) => setStatusNote(text),
            onToken: (delta) => {
              setStatusNote('');
              mdBuffer += delta;
              setMessages((prev) =>
                prev.map((m) => (m.status === 'STREAMING' ? { ...m, content: m.content + delta } : m)),
              );
            },
            onCitation: () => undefined,
            onCompleted: (done) => {
              const finalMd = (done.content || mdBuffer).trim();
              const pdfTitle = inferPdfTitle(finalMd, trimmed.slice(0, 60));
              setStatusNote('Attaching downloadable PDF link…');
              void createServerPdfLink({
                title: pdfTitle,
                subtitle: `Generated by RockAI (${done.provider ?? 'ai'})`,
                content: finalMd,
              })
                .then((builtPdf) => {
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === done.messageId || m.status === 'STREAMING'
                        ? {
                            ...m,
                            id: done.messageId,
                            status: 'COMPLETED',
                            content: finalMd,
                            modelProvider: done.provider,
                            modelName: done.model,
                            generatedPdf: builtPdf,
                          }
                        : m,
                    ),
                  );
                })
                .finally(() => setStatusNote(''));
            },
            onError: (msg) => {
              setError(msg);
              setMessages((prev) => prev.map((m) => (m.status === 'STREAMING' ? { ...m, status: 'FAILED' } : m)));
            },
          },
        );
      } finally {
        abortRef.current = null;
        setStatusNote('');
        setStreaming(false);
      }
      return;
    }

    const imgPrompt = imageMode ? trimmed : !shotDataUrl ? detectImagePrompt(trimmed) : null;
    if (imgPrompt) {
      await sendImagePrompt(trimmed, imgPrompt, shotDataUrl);
      return;
    }

    setError('');
    setInput('');
    if (!overrideImageUrl) setPastedShot(null);
    setStreaming(true);
    setStatusNote(shotDataUrl ? 'Analyzing screenshot…' : 'Routing to best model…');

    const tempUserId = `user-${Date.now()}`;
    const tempAssistantId = `asst-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      {
        id: tempUserId,
        conversationId: activeConvId ?? '',
        role: 'USER',
        content: trimmed,
        attachedImageUrl: shotDataUrl,
        status: 'COMPLETED',
        citations: [],
      },
      { id: tempAssistantId, conversationId: activeConvId ?? '', role: 'ASSISTANT', content: '', status: 'STREAMING', citations: [] },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamChatMessage(
        {
          conversationId: activeConvId ?? undefined,
          content: trimmed,
          imageDataUrl: shotDataUrl,
          mode,
          allowGeneralKnowledge: allowGeneral,
          provider: selectedProvider,
        },
        controller.signal,
        {
          onConversationReady: ({ conversationId, messageId }) => {
            loadedConvRef.current = conversationId;
            if (!activeConvId) setActiveConvId(conversationId);
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? { ...m, id: messageId, conversationId } : m)),
            );
          },
          onStatus: (text) => setStatusNote(text),
          onToken: (delta) => {
            setStatusNote('');
            setMessages((prev) =>
              prev.map((m) => (m.status === 'STREAMING' ? { ...m, content: m.content + delta } : m)),
            );
          },
          onCitation: (citation) => {
            setMessages((prev) =>
              prev.map((m) => (m.status === 'STREAMING' ? { ...m, citations: [...m.citations, citation] } : m)),
            );
          },
          onCompleted: (done) => {
            setStatusNote('');
            setMessages((prev) =>
              prev.map((m) =>
                m.id === done.messageId || m.status === 'STREAMING'
                  ? {
                      ...m,
                      id: done.messageId,
                      content: done.content,
                      status: 'COMPLETED',
                      citations: done.citations ?? m.citations,
                      rewrittenQuery: done.rewrittenQuery,
                      evidenceStatus: done.evidenceStatus,
                      modelName: done.model,
                      modelProvider: done.provider,
                      totalTokens: done.usage?.totalTokens ?? null,
                      latencyMs: done.latencyMs ?? null,
                      firstTokenMs: done.firstTokenMs ?? null,
                    }
                  : m,
              ),
            );
            void qc.invalidateQueries({ queryKey: ['conversations'] });
          },
          onError: (msg) => {
            setError(msg);
            setStatusNote('');
            setMessages((prev) => prev.map((m) => (m.status === 'STREAMING' ? { ...m, status: 'FAILED' } : m)));
          },
        },
      );
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setStatusNote('');
        setMessages((prev) => prev.map((m) => (m.status === 'STREAMING' ? { ...m, status: 'CANCELLED' } : m)));
      } else {
        setError('Streaming connection failed.');
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  }

  function handleContinue() {
    void sendPrompt('Continue seamlessly from exactly where you stopped. Do not repeat earlier paragraphs.');
  }

  function handleStop() {
    abortRef.current?.abort();
  }

  function handleCopy(msg: ChatMessageItem) {
    void navigator.clipboard.writeText(msg.content);
    setCopiedId(msg.id);
    setTimeout(() => setCopiedId(null), 1500);
  }

  async function handleFeedback(msgId: string, score: -1 | 1) {
    await submitMessageFeedback(msgId, score);
    setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, feedbackScore: score } : m)));
  }

  async function handleDownloadSource(docId: string, filename: string) {
    const resp = await apiClient.get(`/documents/${docId}/download`, { responseType: 'blob' });
    const url = URL.createObjectURL(resp.data as Blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleRenameSubmit(id: string) {
    if (!editTitle.trim()) return;
    await renameConversation(id, editTitle.trim());
    setEditingConvId(null);
    void qc.invalidateQueries({ queryKey: ['conversations'] });
  }

  async function handleDeleteConv(id: string) {
    await deleteConversation(id);
    if (activeConvId === id) {
      setActiveConvId(null);
      setMessages([]);
      setShareBanner(null);
    }
    void qc.invalidateQueries({ queryKey: ['conversations'] });
  }

  function handleRegenerate() {
    const lastUser = [...messages].reverse().find((m) => m.role === 'USER');
    if (lastUser) void sendPrompt(lastUser.content, lastUser.attachedImageUrl);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void sendPrompt(input);
  }

  return (
    <div className="flex h-[calc(100vh-8rem)] gap-4 min-h-[560px]">
      {/* Left: Conversations Sidebar (Search, Pin, Folders) */}
      <aside className="hidden md:flex w-72 shrink-0 flex-col rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="p-3 border-b border-slate-800 space-y-2">
          <button
            type="button"
            onClick={() => {
              loadedConvRef.current = null;
              setActiveConvId(null);
              setMessages([]);
              setSelectedCitation(null);
              setPastedShot(null);
              setShareBanner(null);
              setError('');
            }}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-500"
          >
            <MessageSquarePlus className="h-4 w-4" /> New Conversation
          </button>

          {/* Search */}
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chats…"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 pl-8 pr-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>

          {/* Folders Filter Pills */}
          <div className="flex flex-wrap items-center gap-1">
            {(['ALL', 'PINNED', ...chatMeta.folders] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFolderFilter(f)}
                className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition ${
                  folderFilter === f
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {f === 'ALL' ? 'All' : f === 'PINNED' ? 'Pinned' : f}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setShowFolderInput((v) => !v)}
              className="rounded-md bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
              title="Add folder"
            >
              <FolderPlus className="h-3 w-3" />
            </button>
          </div>
          {showFolderInput && (
            <form onSubmit={handleAddFolder} className="flex gap-1">
              <input
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="Folder name…"
                className="flex-1 rounded bg-slate-950 border border-slate-700 px-2 py-1 text-[11px] text-white"
              />
              <button type="submit" className="rounded bg-amber-600 px-2 py-1 text-[10px] font-semibold text-white">
                Add
              </button>
            </form>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sortedConversations.map((conv) => {
            const isPinned = chatMeta.pinnedIds.includes(conv.id);
            const assignedFolder = chatMeta.folderMap[conv.id] ?? '';
            return (
              <div
                key={conv.id}
                className={`group rounded-lg px-2.5 py-2 text-xs cursor-pointer transition ${
                  conv.id === activeConvId
                    ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/30'
                    : 'text-slate-300 hover:bg-slate-800/70 border border-transparent'
                }`}
                onClick={() => {
                  setShareBanner(null);
                  setActiveConvId(conv.id);
                }}
              >
                {editingConvId === conv.id ? (
                  <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
                    <input
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded bg-slate-950 px-1.5 py-0.5 text-xs text-white"
                      onKeyDown={(e) => e.key === 'Enter' && void handleRenameSubmit(conv.id)}
                    />
                    <button type="button" onClick={() => void handleRenameSubmit(conv.id)}>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="inline-flex items-center gap-1 min-w-0">
                        {isPinned && <Pin className="h-3 w-3 shrink-0 text-amber-400" />}
                        <span className="truncate">{conv.title}</span>
                      </span>
                      <div className="hidden group-hover:flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => togglePin(conv.id)}
                          className={isPinned ? 'text-amber-400' : 'text-slate-400 hover:text-amber-300'}
                          title={isPinned ? 'Unpin' : 'Pin chat'}
                        >
                          <Pin className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingConvId(conv.id);
                            setEditTitle(conv.title);
                          }}
                          className="text-slate-400 hover:text-white"
                          title="Rename"
                        >
                          <Edit2 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteConv(conv.id)}
                          className="text-slate-400 hover:text-rose-400"
                          title="Delete"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1" onClick={(e) => e.stopPropagation()}>
                      <select
                        value={assignedFolder}
                        onChange={(e) => assignFolder(conv.id, e.target.value)}
                        className="rounded bg-slate-950/70 border border-slate-800 px-1 py-0.5 text-[9px] text-slate-400"
                        aria-label="Move chat to folder"
                      >
                        <option value="">No folder</option>
                        {chatMeta.folders.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {sortedConversations.length === 0 && (
            <p className="px-2 py-4 text-center text-[11px] text-slate-500">
              {searchQuery ? 'No matching chats.' : 'No saved conversations yet.'}
            </p>
          )}
        </div>
      </aside>

      {/* Center: Streaming Chat Area */}
      <section className="flex-1 flex flex-col rounded-xl border border-slate-800 bg-slate-900/40 overflow-hidden min-w-0">
        {/* Top Bar (Export JSON/MD/PDF + Share + RAG Controls) */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-4 py-2.5 bg-slate-900/70">
          <span className="text-sm font-semibold text-white mr-auto">AI Chat Engine</span>

          {activeConvId && (
            <>
              <button
                type="button"
                onClick={() => void handleShare()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                title="Create shareable read-only link"
              >
                <Share2 className="h-3.5 w-3.5" /> Share
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setExportOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" /> Export
                </button>
                {exportOpen && (
                  <div className="absolute right-0 top-8 z-20 w-36 rounded-lg border border-slate-700 bg-slate-950 p-1 shadow-xl text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setExportOpen(false);
                        exportConversationAsJson(activeConvTitle, messages);
                      }}
                      className="w-full text-left rounded px-2.5 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      Export JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setExportOpen(false);
                        exportConversationAsMarkdown(activeConvTitle, messages);
                      }}
                      className="w-full text-left rounded px-2.5 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      Export Markdown
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setExportOpen(false);
                        void exportMarkdownWithJsPdf({
                          title: activeConvTitle,
                          content: conversationToMarkdown(messages),
                        });
                      }}
                      className="w-full text-left rounded px-2.5 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      Export PDF
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'hybrid' | 'semantic' | 'keyword')}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white"
          >
            <option value="hybrid">Hybrid (RRF)</option>
            <option value="semantic">Semantic (pgvector)</option>
            <option value="keyword">Keyword (FTS)</option>
          </select>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={allowGeneral}
              onChange={(e) => setAllowGeneral(e.target.checked)}
              className="accent-indigo-500"
            />
            General
          </label>
        </div>

        {shareBanner && (
          <div className="flex items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-1.5 text-[11px] text-emerald-200">
            <span className="truncate">
              Share link copied (7-day TTL):{' '}
              <a href={shareBanner} target="_blank" rel="noopener noreferrer" className="underline">
                {shareBanner}
              </a>
            </span>
            <button type="button" onClick={() => setShareBanner(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Messages */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.length === 0 && (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-2">
              <p className="text-base font-semibold text-white">RockAI Smart Chat Engine</p>
              <p className="text-xs text-slate-400">
                Try <strong>Auto Model Routing</strong>, optional <strong>Multi-Model Council</strong> (2–3 AI models compared &amp; synthesized), branching, folders, pins, exports &amp; share links.
              </p>
            </div>
          )}

          {messages.map((msg) => (
            <div key={msg.id} className={`flex ${msg.role === 'USER' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[90%] rounded-2xl px-4 py-3 text-sm ${
                  msg.role === 'USER'
                    ? 'bg-brand-600 text-white'
                    : 'border border-slate-800 bg-slate-900/90 text-slate-100'
                }`}
              >
                {msg.role === 'ASSISTANT' ? (
                  msg.council ? (
                    <CouncilCompareCard
                      council={msg.council}
                      onSelectAnswer={(picked) =>
                        setMessages((prev) =>
                          prev.map((m) => (m.id === msg.id ? { ...m, content: picked } : m)),
                        )
                      }
                    />
                  ) : msg.generatedImage ? (
                    <GeneratedImageCard image={msg.generatedImage} dark />
                  ) : msg.generatedPdf ? (
                    <div className="space-y-2.5">
                      {msg.content && <MarkdownRenderer content={msg.content} />}
                      <GeneratedPdfCard pdf={msg.generatedPdf} dark />
                    </div>
                  ) : (
                    <MarkdownRenderer content={msg.content || (msg.status === 'STREAMING' ? '…' : '')} />
                  )
                ) : (
                  <div className="space-y-2">
                    {msg.attachedImageUrl && (
                      <img
                        src={msg.attachedImageUrl}
                        alt="Attached screenshot"
                        className="max-h-56 max-w-full rounded-xl border border-white/15 bg-black/20 object-contain"
                      />
                    )}
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                )}

                {msg.citations && msg.citations.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-800 pt-2">
                    {msg.citations.map((c) => (
                      <button
                        key={c.citationIndex}
                        type="button"
                        onClick={() => setSelectedCitation(c)}
                        className="inline-flex items-center gap-1 rounded-full border border-indigo-500/40 bg-indigo-500/10 px-2 py-0.5 text-[11px] text-indigo-300 hover:bg-indigo-500/20"
                      >
                        <FileText className="h-3 w-3" /> [{c.citationIndex}] {c.documentName} p.{c.pageNumber}
                      </button>
                    ))}
                  </div>
                )}

                {msg.role === 'ASSISTANT' && msg.status !== 'STREAMING' && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    <button type="button" onClick={() => handleCopy(msg)} className="hover:text-slate-200" title="Copy">
                      {copiedId === msg.id ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                    {!msg.generatedImage && msg.content && (
                      <button
                        type="button"
                        onClick={() =>
                          void exportMarkdownWithJsPdf({
                            title: activeConvTitle,
                            subtitle: msg.modelName ? `Model: ${msg.modelName}` : undefined,
                            content: msg.content,
                          })
                        }
                        className="hover:text-amber-300"
                        title="Export response as PDF"
                      >
                        <FileDown className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button type="button" onClick={handleRegenerate} className="hover:text-slate-200" title="Regenerate">
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    {!msg.generatedImage && !msg.generatedPdf && (
                      <button
                        type="button"
                        onClick={handleContinue}
                        className="inline-flex items-center gap-0.5 hover:text-amber-300"
                        title="Continue response"
                      >
                        <FastForward className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {activeConvId && (
                      <button
                        type="button"
                        onClick={() => void handleBranch(msg)}
                        className="inline-flex items-center gap-0.5 hover:text-indigo-300"
                        title="Branch new conversation from here"
                      >
                        <GitFork className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleFeedback(msg.id, 1)}
                      className={msg.feedbackScore === 1 ? 'text-emerald-400' : 'hover:text-slate-200'}
                      title="Helpful"
                    >
                      <ThumbsUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleFeedback(msg.id, -1)}
                      className={msg.feedbackScore === -1 ? 'text-rose-400' : 'hover:text-slate-200'}
                      title="Not helpful"
                    >
                      <ThumbsDown className="h-3.5 w-3.5" />
                    </button>
                    {msg.modelName && <span>{msg.modelName}</span>}
                    {msg.totalTokens ? <span>• {msg.totalTokens} tok</span> : null}
                    {msg.latencyMs ? <span>• {msg.latencyMs}ms</span> : null}
                    {msg.status === 'CANCELLED' && <span className="text-amber-400">• Stopped</span>}
                  </div>
                )}
              </div>
            </div>
          ))}

          {statusNote && <p className="text-xs text-indigo-300 animate-pulse">{statusNote}</p>}
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Attach Bar + Composer */}
        <div className="border-t border-slate-800 p-3 space-y-2 bg-slate-900/70">
          <DocumentUploadDropzone compact onUploaded={() => setError('')} />
          <form
            onSubmit={handleSubmit}
            onDragOver={(e) => {
              const hasImage = Array.from(e.dataTransfer?.items ?? []).some(
                (item) => item.kind === 'file' && item.type.startsWith('image/'),
              );
              if (hasImage) {
                e.preventDefault();
                setIsDraggingOver(true);
              }
            }}
            onDragLeave={() => setIsDraggingOver(false)}
            onDrop={(e) => {
              const images = extractImageFilesFromDataTransfer(e.dataTransfer?.items, e.dataTransfer?.files);
              setIsDraggingOver(false);
              if (images.length === 0) return;
              e.preventDefault();
              void attachScreenshotFile(images[0]);
            }}
            className={`space-y-2 rounded-xl transition ${
              isDraggingOver ? 'border-2 border-dashed border-amber-500 bg-amber-500/10 p-2' : ''
            }`}
          >
            {pastedShot && (
              <div className="flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2">
                <img
                  src={pastedShot.dataUrl}
                  alt={pastedShot.name}
                  className="h-12 w-12 shrink-0 rounded-md border border-amber-500/30 bg-slate-950 object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-white">{pastedShot.name}</p>
                  <p className="text-[11px] text-amber-300">
                    {formatBytesCompact(pastedShot.sizeBytes)} • Ready for Vision AI
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPastedShot(null);
                    setStatusNote('');
                  }}
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  title="Remove screenshot"
                  aria-label="Remove screenshot"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            <div className="flex flex-wrap gap-2 items-center">
              <input
                ref={screenshotInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={(e) => {
                  void attachScreenshotFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => screenshotInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
                title="Attach or Ctrl+V paste a screenshot for Vision AI"
              >
                <ImagePlus className="h-3.5 w-3.5" /> Screenshot
              </button>
              <Link
                to="/voice"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2.5 text-xs font-medium text-amber-300 hover:bg-slate-800 transition"
                title="Open real-time Voice Assistant"
              >
                <Mic className="h-3.5 w-3.5" /> Voice
              </Link>
              <button
                type="button"
                onClick={() => {
                  setCouncilMode((v) => !v);
                  setImageMode(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2.5 text-xs font-medium transition ${
                  councilMode
                    ? 'border-indigo-500 bg-indigo-600 text-white'
                    : 'border-slate-700 bg-slate-950 text-indigo-300 hover:bg-slate-800'
                }`}
                title="Optional Multi-Model Intelligence: runs 2–3 models in parallel + evaluator synthesis"
              >
                <Sparkles className="h-3.5 w-3.5" /> {councilMode ? `Council (${councilCount})` : 'Council'}
              </button>
              {councilMode && (
                <select
                  value={councilCount}
                  onChange={(e) => setCouncilCount(Number(e.target.value) as 2 | 3)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2.5 text-xs text-white"
                  aria-label="Number of comparison models"
                >
                  <option value={2}>2 models</option>
                  <option value={3}>3 models</option>
                </select>
              )}
              <button
                type="button"
                onClick={() => {
                  setImageMode((v) => !v);
                  setCouncilMode(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2.5 text-xs font-medium transition ${
                  imageMode
                    ? 'border-amber-500 bg-amber-600 text-white'
                    : 'border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800'
                }`}
                title="Toggle Image Generation Mode"
              >
                <ImageIcon className="h-3.5 w-3.5" /> {imageMode ? 'Image On' : 'Image'}
              </button>
              {imageMode ? (
                <>
                  <select
                    value={imageRatio}
                    onChange={(e) => setImageRatio(e.target.value as ImageAspectRatio)}
                    aria-label="Select image aspect ratio"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2.5 text-xs font-medium text-white focus:border-brand-500 focus:outline-none"
                  >
                    <option value="1:1">1:1</option>
                    <option value="16:9">16:9</option>
                    <option value="9:16">9:16</option>
                    <option value="4:3">4:3</option>
                    <option value="3:4">3:4</option>
                  </select>
                  <select
                    value={selectedImageProvider}
                    onChange={(e) => setSelectedImageProvider(e.target.value as ImageProviderId)}
                    aria-label="Select image provider"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2.5 text-xs font-medium text-white focus:border-brand-500 focus:outline-none"
                  >
                    <option value="auto">Auto (Free/Key)</option>
                    {(imageProvidersQuery.data && imageProvidersQuery.data.length > 0
                      ? imageProvidersQuery.data
                      : [{ id: 'pollinations', label: 'Pollinations (Free)', model: 'flux / turbo', available: true }]
                    ).map((p) => (
                      <option key={p.id} value={p.id} disabled={!p.available}>
                        {p.label}{!p.available ? ' (no key)' : ''}
                      </option>
                    ))}
                  </select>
                </>
              ) : !councilMode ? (
                <select
                  value={selectedProvider}
                  onChange={(e) =>
                    setSelectedProvider(e.target.value as 'auto' | 'gemini' | 'groq' | 'grok' | 'nvidia' | 'kimi' | 'openrouter' | 'openai')
                  }
                  aria-label="Select AI model provider"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2.5 text-xs font-medium text-white focus:border-brand-500 focus:outline-none"
                >
                  <option value="auto">Auto (Task Smart)</option>
                  {(providersQuery.data && providersQuery.data.length > 0
                    ? providersQuery.data
                    : [
                        { id: 'groq', label: 'Groq • GPT-OSS 120B', model: 'openai/gpt-oss-120b', available: true },
                        { id: 'gemini', label: 'Gemini 3.5 Flash Lite', model: 'gemini-3.5-flash-lite', available: true },
                      ]
                  ).map((p) => (
                    <option key={p.id} value={p.id} disabled={!p.available}>
                      {p.label}{!p.available ? ' (no key)' : ''}
                    </option>
                  ))}
                </select>
              ) : null}

              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  councilMode
                    ? 'Ask a complex question to compare 2–3 models & synthesize the best answer…'
                    : pastedShot
                      ? 'Ask about this screenshot (or press Send to analyze)…'
                      : imageMode
                        ? 'Describe the image to generate…'
                        : 'Ask a question, press Ctrl+V to paste a screenshot, or "image banao …"'
                }
                className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-brand-500 focus:outline-none"
              />
              {streaming ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-500"
                >
                  <Square className="h-4 w-4" /> Stop
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim() && !pastedShot}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-500 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" /> {councilMode ? 'Compare' : 'Send'}
                </button>
              )}
            </div>
          </form>
        </div>
      </section>

      {/* Right: Source Citation Drawer */}
      {selectedCitation && (
        <aside className="hidden lg:flex w-80 shrink-0 flex-col rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3 overflow-y-auto">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
                Source [{selectedCitation.citationIndex}]
              </p>
              <h3 className="text-sm font-semibold text-white">{selectedCitation.documentName}</h3>
              <p className="text-xs text-slate-400">
                Page {selectedCitation.pageNumber}
                {selectedCitation.sectionTitle ? ` • ${selectedCitation.sectionTitle}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedCitation(null)}
              className="text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
            {selectedCitation.quotedText}
          </div>
          <button
            type="button"
            onClick={() => void handleDownloadSource(selectedCitation.documentId, selectedCitation.documentName)}
            className="w-full rounded-lg border border-slate-700 bg-slate-800 py-2 text-xs font-medium text-white hover:bg-slate-700"
          >
            Download Original Document
          </button>
        </aside>
      )}
    </div>
  );
}
