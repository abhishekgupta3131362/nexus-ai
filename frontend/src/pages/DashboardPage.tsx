import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FastForward,
  FileDown,
  Image as ImageIcon,
  ImagePlus,
  ListTodo,
  Loader2,
  Mail,
  Mic,
  Paperclip,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Square,
  UserRound,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { GeneratedImageCard } from '@/components/GeneratedImageCard';
import { GeneratedPdfCard } from '@/components/GeneratedPdfCard';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { useUiStore } from '@/contexts/uiStore';
import { listChatProviders, streamChatMessage } from '@/services/chatService';
import { listDocuments, uploadDocument } from '@/services/documentService';
import {
  detectImagePrompt,
  generateImage,
  listImageProviders,
  type ImageAspectRatio,
  type ImageProviderId,
} from '@/services/imageService';
import type { GeneratedImagePayload, GeneratedPdfPayload, MessageCitationItem } from '@/types/chat';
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
import { envConfig } from '@/utils/env';

interface HomeTurn {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  attachedImageUrl?: string;
  citations?: MessageCitationItem[];
  provider?: string;
  model?: string;
  generatedImage?: GeneratedImagePayload;
  generatedPdf?: GeneratedPdfPayload;
}

const TEMPLATE_CHATS = [
  {
    text: 'Summarize the key points from my uploaded documents with citations.',
    icon: UserRound,
  },
  {
    text: 'Draft a crisp follow-up email summarizing yesterday’s project milestones.',
    icon: Mail,
  },
  {
    text: 'Explain trigonometric identities clearly with formatted formulas and examples.',
    icon: ListTodo,
  },
];

export function DashboardPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const mediaRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const { setAgentActivity, setTopRagSource } = useUiStore();

  const [prompt, setPrompt] = useState('');
  const [useKnowledge, setUseKnowledge] = useState(true);
  const [imageMode, setImageMode] = useState(false);
  const imageModeRef = useRef(imageMode);
  imageModeRef.current = imageMode;
  const [imageRatio, setImageRatio] = useState<ImageAspectRatio>('1:1');
  const [selectedImageProvider, setSelectedImageProvider] = useState<ImageProviderId>('auto');
  const [selectedProvider, setSelectedProvider] = useState<'auto' | 'gemini' | 'groq' | 'grok' | 'nvidia' | 'kimi' | 'openrouter' | 'openai'>('auto');
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [turns, setTurns] = useState<HomeTurn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [streamStatus, setStreamStatus] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [uploadNote, setUploadNote] = useState('');
  const [pastedShot, setPastedShot] = useState<PastedScreenshot | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  async function attachScreenshotFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setUploadNote('⚠️ Only image screenshots (PNG, JPG, WEBP) can be pasted here.');
      return;
    }
    try {
      const shot = await compressImageFile(file);
      setPastedShot(shot);
      setUploadNote(
        imageModeRef.current
          ? `Reference image ready (${formatBytesCompact(shot.sizeBytes)}) — press Send to edit with FLUX.1 Kontext!`
          : `Screenshot ready (${formatBytesCompact(shot.sizeBytes)}) — press Send to analyze!`,
      );
    } catch {
      setUploadNote('⚠️ Could not read pasted image. Try PNG, JPG, or WEBP.');
    }
  }

  // Silently wake up backend + AI service once on page load so Render free tier is warm before first message.
  useEffect(() => {
    void fetch(`${envConfig.apiBaseUrl}/health`).catch(() => undefined);
  }, []);

  // Global Ctrl+V / Cmd+V screenshot paste handler (works in composer or anywhere on Home).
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

  useEffect(() => {
    if (!streaming) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Number(((Date.now() - startedAt) / 1000).toFixed(1)));
    }, 200);
    return () => window.clearInterval(timer);
  }, [streaming]);

  const docsQuery = useQuery({
    queryKey: ['documents-summary'],
    queryFn: () => listDocuments({ page: 1, limit: 5 }),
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

  function startNewChat() {
    setActiveConvId(null);
    setTurns([]);
    setPrompt('');
    setPastedShot(null);
    setUploadNote('');
  }

  async function runImageGen(displayText: string, imgPrompt: string, refDataUrl?: string) {
    setPrompt('');
    if (refDataUrl) {
      setPastedShot(null);
      setUploadNote('');
    }
    setStreaming(true);
    setAgentActivity({ searching: 'done', retrieving: 'idle', generating: 'active' });

    const userTurnId = `u-${Date.now()}`;
    const assistantTurnId = `a-${Date.now()}`;
    setTurns((prev) => [
      ...prev,
      { id: userTurnId, role: 'USER', content: displayText, ...(refDataUrl ? { attachedImageUrl: refDataUrl } : {}) },
      { id: assistantTurnId, role: 'ASSISTANT', content: `Generating image for: "${imgPrompt}"…` },
    ]);

    try {
      const result = await generateImage({
        prompt: imgPrompt,
        aspectRatio: imageRatio,
        provider: selectedImageProvider,
        ...(refDataUrl ? { imageDataUrl: refDataUrl } : {}),
      });
      setTurns((prev) =>
        prev.map((t) =>
          t.id === assistantTurnId
            ? {
                ...t,
                content: '',
                provider: result.provider,
                model: result.model,
                generatedImage: result,
              }
            : t,
        ),
      );
      setAgentActivity({ searching: 'done', retrieving: 'done', generating: 'done' });
      void qc.invalidateQueries({ queryKey: ['image-gallery'] });
    } catch (err: unknown) {
      const axErr = err as { response?: { data?: { error?: { message?: string } } }; message?: string };
      const msg = axErr.response?.data?.error?.message || axErr.message || 'Image generation failed.';
      setTurns((prev) =>
        prev.map((t) => (t.id === assistantTurnId ? { ...t, content: `⚠️ ${msg}` } : t)),
      );
      setAgentActivity({ searching: 'idle', retrieving: 'idle', generating: 'idle' });
    } finally {
      setStreaming(false);
    }
  }

  async function runQuickAsk(text: string) {
    const shot = pastedShot;
    const raw = text.trim();
    if ((!raw && !shot) || streaming) return;

    const q = raw || 'Analyze this screenshot carefully, extract key text or errors, and explain clearly.';

    const hasPriorAssistant = turns.some(
      (t) => t.role === 'ASSISTANT' && !t.generatedImage && !t.generatedPdf && t.content.trim().length > 0,
    );
    const autoPdf = !shot ? detectPdfRequest(q, hasPriorAssistant) : null;
    if (autoPdf) {
      setPrompt('');
      setUploadNote('');
      const userTurnId = `u-${Date.now()}`;
      const assistantTurnId = `a-${Date.now()}`;

      if (autoPdf.mode === 'export_previous') {
        const lastAssistant = [...turns]
          .reverse()
          .find((t) => t.role === 'ASSISTANT' && !t.generatedImage && !t.generatedPdf && t.content.trim());
        if (!lastAssistant) {
          setTurns((prev) => [
            ...prev,
            { id: userTurnId, role: 'USER', content: q },
            {
              id: assistantTurnId,
              role: 'ASSISTANT',
              content: 'Tell me what topic you want in the PDF — e.g. *"Dandi March notes and give PDF link"*.',
            },
          ]);
          return;
        }
        setStreaming(true);
        setStreamStatus('Creating direct PDF download link…');
        setTurns((prev) => [
          ...prev,
          { id: userTurnId, role: 'USER', content: q },
          { id: assistantTurnId, role: 'ASSISTANT', content: '', citations: [] },
        ]);
        try {
          const pdfTitle = inferPdfTitle(lastAssistant.content, 'RockAI Notes');
          const builtPdf = await createServerPdfLink({
            title: pdfTitle,
            subtitle: 'Exported from RockAI Conversation',
            content: lastAssistant.content,
          });
          setTurns((prev) =>
            prev.map((t) =>
              t.id === assistantTurnId
                ? {
                    ...t,
                    content: builtPdf.downloadUrl
                      ? 'Here is your direct downloadable PDF link:'
                      : 'Your PDF is ready — click **Download PDF** below.',
                    provider: builtPdf.engine,
                    model: 'vector',
                    generatedPdf: builtPdf,
                  }
                : t,
            ),
          );
        } catch {
          setTurns((prev) =>
            prev.map((t) => (t.id === assistantTurnId ? { ...t, content: '⚠️ Failed to create PDF link.' } : t)),
          );
        } finally {
          setStreamStatus('');
          setStreaming(false);
        }
        return;
      }

      // answer_and_pdf mode: stream the complete answer AND attach a real clickable PDF download link right underneath
      setStreaming(true);
      setStreamStatus('Generating answer & PDF download link…');
      setTurns((prev) => [
        ...prev,
        { id: userTurnId, role: 'USER', content: q },
        { id: assistantTurnId, role: 'ASSISTANT', content: '', citations: [] },
      ]);
      const controller = new AbortController();
      abortRef.current = controller;
      let mdBuffer = '';
      try {
        await streamChatMessage(
          {
            conversationId: activeConvId ?? undefined,
            content: q,
            mode: useKnowledge ? 'hybrid' : 'keyword',
            allowGeneralKnowledge: true,
            provider: selectedProvider,
          },
          controller.signal,
          {
            onConversationReady: ({ conversationId }) => {
              if (!activeConvId) setActiveConvId(conversationId);
            },
            onStatus: (msg) => setStreamStatus(msg),
            onToken: (delta) => {
              setStreamStatus('');
              mdBuffer += delta;
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantTurnId ? { ...t, content: t.content + delta } : t)),
              );
            },
            onCitation: () => undefined,
            onCompleted: (done) => {
              const finalMd = (done.content || mdBuffer).trim();
              const pdfTitle = inferPdfTitle(finalMd, q.slice(0, 60));
              setStreamStatus('Attaching downloadable PDF link…');
              void createServerPdfLink({
                title: pdfTitle,
                subtitle: `Generated by RockAI (${done.provider ?? 'ai'})`,
                content: finalMd,
              })
                .then((builtPdf) => {
                  setTurns((prev) =>
                    prev.map((t) =>
                      t.id === assistantTurnId
                        ? {
                            ...t,
                            content: finalMd,
                            provider: done.provider,
                            model: done.model,
                            generatedPdf: builtPdf,
                          }
                        : t,
                    ),
                  );
                })
                .finally(() => setStreamStatus(''));
            },
            onError: (err) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === assistantTurnId ? { ...t, content: `⚠️ ${err}` } : t)),
              );
            },
          },
        );
      } finally {
        abortRef.current = null;
        setStreamStatus('');
        setStreaming(false);
      }
      return;
    }

    const autoImagePrompt = imageMode ? q : !shot ? detectImagePrompt(q) : null;
    if (autoImagePrompt) {
      await runImageGen(q, autoImagePrompt, shot?.dataUrl);
      return;
    }

    setPrompt('');
    setPastedShot(null);
    setUploadNote('');
    setStreaming(true);
    setStreamStatus(shot ? 'Analyzing screenshot…' : 'Connecting…');
    setAgentActivity({ searching: 'active', retrieving: 'idle', generating: 'idle' });

    const userTurnId = `u-${Date.now()}`;
    const assistantTurnId = `a-${Date.now()}`;
    setTurns((prev) => [
      ...prev,
      { id: userTurnId, role: 'USER', content: q, attachedImageUrl: shot?.dataUrl },
      { id: assistantTurnId, role: 'ASSISTANT', content: '', citations: [] },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamChatMessage(
        {
          conversationId: activeConvId ?? undefined,
          content: q,
          imageDataUrl: shot?.dataUrl,
          mode: useKnowledge ? 'hybrid' : 'keyword',
          allowGeneralKnowledge: true,
          provider: selectedProvider,
        },
        controller.signal,
        {
          onConversationReady: ({ conversationId }) => {
            if (!activeConvId) setActiveConvId(conversationId);
          },
          onStatus: (msg) => {
            setStreamStatus(msg);
            if (msg.toLowerCase().includes('searching')) {
              setAgentActivity({ searching: 'done', retrieving: 'active', generating: 'idle' });
            } else {
              setAgentActivity({ searching: 'done', retrieving: 'done', generating: 'active' });
            }
          },
          onToken: (delta) => {
            setStreamStatus('');
            setAgentActivity({ searching: 'done', retrieving: 'done', generating: 'active' });
            setTurns((prev) =>
              prev.map((t) => (t.id === assistantTurnId ? { ...t, content: t.content + delta } : t)),
            );
          },
          onCitation: (cite) => {
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId ? { ...t, citations: [...(t.citations ?? []), cite] } : t,
              ),
            );
          },
          onCompleted: (done) => {
            setStreamStatus('');
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId
                  ? {
                      ...t,
                      content: done.content,
                      citations: done.citations ?? t.citations,
                      provider: done.provider,
                      model: done.model,
                    }
                  : t,
              ),
            );
            setAgentActivity({ searching: 'done', retrieving: 'done', generating: 'done' });
            if (done.citations?.[0]) {
              setTopRagSource({
                title: done.citations[0].documentName,
                relevance: Math.min(99, Math.max(60, Math.round((done.citations[0].relevanceScore || 0.85) * 100))),
                documentId: done.citations[0].documentId,
              });
            }
          },
          onError: (err) => {
            setStreamStatus('');
            setTurns((prev) =>
              prev.map((t) => (t.id === assistantTurnId ? { ...t, content: `⚠️ ${err}` } : t)),
            );
            setAgentActivity({ searching: 'idle', retrieving: 'idle', generating: 'idle' });
          },
        },
      );
    } catch (err) {
      const isAbort = (err as Error)?.name === 'AbortError';
      setStreamStatus('');
      setTurns((prev) =>
        prev.map((t) =>
          t.id === assistantTurnId && !t.content
            ? { ...t, content: isAbort ? '*(Stopped.)*' : '⚠️ Connection failed. Please try again.' }
            : t,
        ),
      );
      setAgentActivity({ searching: 'idle', retrieving: 'idle', generating: 'idle' });
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  }

  async function handleQuickUpload(file: File | undefined) {
    if (!file) return;
    setUploadNote(`Uploading ${file.name}…`);
    try {
      await uploadDocument(file, { name: file.name });
      setUploadNote(`Uploaded "${file.name}" — indexing into Knowledge Base!`);
      void docsQuery.refetch();
    } catch {
      setUploadNote(`Could not upload "${file.name}".`);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void runQuickAsk(prompt);
  }

  return (
    <div className="min-h-[calc(100vh-8rem)] flex flex-col justify-between max-w-5xl mx-auto pt-8 sm:pt-12 pb-6 gap-10">
      {/* Center Hero + Composer */}
      <div className="flex flex-col items-center text-center space-y-5">
        {/* Centered Brand Emblem */}
        <div className="h-16 w-16 overflow-hidden rounded-2xl border border-amber-500/30 bg-black shadow-[0_8px_28px_-8px_rgba(201,109,27,0.45)] p-1">
          <img
            src="/abhi-logo.jpg?v=3"
            alt="RockAI"
            className="h-full w-full object-contain scale-[1.45]"
          />
        </div>

        <div className="space-y-2.5 max-w-2xl">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900">
            Welcome to RockAI, Your AI Copilot Awaits.
          </h1>
          <p className="text-xs sm:text-sm text-zinc-500 leading-relaxed max-w-lg mx-auto">
            Discover smarter conversations, automated insights, and grounded RAG knowledge — all in one dashboard. Let&apos;s get you started.
          </p>
        </div>

        {/* Multi-Turn Live Conversation Thread (keeps full conversation memory!) */}
        {turns.length > 0 && (
          <div className="w-full max-w-2xl space-y-3 text-left">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-medium text-zinc-500">
                Active thread • memory preserved across follow-ups
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={startNewChat}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:bg-stone-50"
                >
                  <RotateCcw className="h-3 w-3" /> New Chat
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/chat')}
                  className="text-[11px] font-medium text-amber-700 hover:underline"
                >
                  Open full chat →
                </button>
              </div>
            </div>

            {turns.map((turn) =>
              turn.role === 'USER' ? (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-zinc-900 px-4 py-2.5 text-sm text-white space-y-2">
                    {turn.attachedImageUrl && (
                      <img
                        src={turn.attachedImageUrl}
                        alt="Attached screenshot"
                        className="max-h-56 max-w-full rounded-xl border border-white/15 bg-black/20 object-contain"
                      />
                    )}
                    <p className="whitespace-pre-wrap">{turn.content}</p>
                  </div>
                </div>
              ) : (
                <div key={turn.id} className="omni-card rounded-2xl p-5 sm:p-6 space-y-3">
                  <div className="flex items-center justify-between border-b border-stone-100 pb-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-amber-800">
                      <Sparkles className="h-3.5 w-3.5 text-amber-600" /> RockAI
                      {turn.model && (
                        <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-normal text-zinc-500">
                          {turn.provider} • {turn.model}
                        </span>
                      )}
                    </span>
                    {!turn.generatedImage && turn.content && !streaming && (
                      <div className="flex items-center gap-1.5">
                        {!turn.generatedPdf && (
                          <button
                            type="button"
                            onClick={() =>
                              void runQuickAsk(
                                'Continue seamlessly from exactly where you stopped. Do not repeat earlier paragraphs.',
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-2 py-0.5 text-[10px] font-medium text-zinc-600 hover:border-amber-300 hover:text-amber-800 transition"
                            title="Continue response"
                          >
                            <FastForward className="h-3 w-3" /> Continue
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void exportMarkdownWithJsPdf({
                              title: 'RockAI Answer',
                              subtitle: turn.model ? `Generated by ${turn.provider} • ${turn.model}` : undefined,
                              content: turn.content,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-[#eceae6] bg-white px-2 py-0.5 text-[10px] font-medium text-zinc-600 hover:border-amber-300 hover:text-amber-800 transition"
                          title="Export response as PDF"
                        >
                          <FileDown className="h-3 w-3" /> PDF
                        </button>
                      </div>
                    )}
                  </div>
                  {turn.generatedImage ? (
                    <GeneratedImageCard image={turn.generatedImage} />
                  ) : turn.generatedPdf ? (
                    <div className="space-y-2.5">
                      {turn.content && <MarkdownRenderer content={turn.content} />}
                      <GeneratedPdfCard pdf={turn.generatedPdf} />
                    </div>
                  ) : turn.content ? (
                    <MarkdownRenderer content={turn.content} />
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-zinc-500 py-1">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" />
                      <span>
                        {streamStatus || 'Generating…'} {elapsedSec > 0 ? `(${elapsedSec.toFixed(1)}s)` : ''}
                      </span>
                    </div>
                  )}
                  {turn.citations && turn.citations.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-3 border-t border-stone-100">
                      {turn.citations.map((c) => (
                        <span
                          key={c.citationIndex}
                          className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] text-amber-800"
                        >
                          [{c.citationIndex}] {c.documentName} p.{c.pageNumber}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ),
            )}
          </div>
        )}

        {/* Floating White Composer Card */}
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
          className={`w-full max-w-2xl omni-card rounded-2xl p-4 sm:p-5 text-left transition ${
            isDraggingOver
              ? 'border-2 border-dashed border-[#c96d1b] bg-amber-50/50 shadow-[0_12px_36px_-18px_rgba(201,109,27,0.45)]'
              : 'focus-within:border-amber-400/70 focus-within:shadow-[0_12px_36px_-18px_rgba(201,109,27,0.35)]'
          }`}
        >
          {pastedShot && (
            <div className="mb-3 flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-2">
              <img
                src={pastedShot.dataUrl}
                alt={pastedShot.name}
                className="h-14 w-14 shrink-0 rounded-lg border border-amber-200/80 bg-white object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-zinc-900">{pastedShot.name}</p>
                <p className="text-[11px] text-amber-800">
                  {formatBytesCompact(pastedShot.sizeBytes)} • Ready for Vision AI
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPastedShot(null);
                  setUploadNote('');
                }}
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-amber-100 hover:text-zinc-900 transition"
                title="Remove screenshot"
                aria-label="Remove screenshot"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="flex items-start gap-2.5">
            <Search className="h-4 w-4 text-zinc-400 mt-1 shrink-0" />
            <textarea
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void runQuickAsk(prompt);
                }
              }}
              placeholder={
                pastedShot
                  ? 'Ask anything about this screenshot (or press Send to auto-analyze)…'
                  : imageMode
                    ? 'Describe the image you want to generate (e.g. a glowing orange glass workspace at sunset)...'
                    : turns.length > 0
                      ? 'Ask a follow-up question, press Ctrl+V for a screenshot, or say "generate an image of..."'
                      : 'Ask anything, press Ctrl+V to paste a screenshot, or type "image banao ..."'
              }
              className="w-full resize-none bg-transparent text-sm text-zinc-800 placeholder:text-zinc-400 focus:outline-none"
            />
          </div>

          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.docx,.txt,.csv,.md,.json,.png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => {
              void handleQuickUpload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <input
            ref={mediaRef}
            type="file"
            accept=".png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => {
              void attachScreenshotFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-stone-100">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#eceae6] bg-[#fafaf9] px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-100 transition"
              >
                <Paperclip className="h-3.5 w-3.5 text-zinc-500" /> Attach
              </button>
              <button
                type="button"
                onClick={() => mediaRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#eceae6] bg-[#fafaf9] px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-100 transition"
                title="Attach or Ctrl+V paste a screenshot for Vision AI"
              >
                <ImagePlus className="h-3.5 w-3.5 text-zinc-500" /> Paste / Image
              </button>
              <button
                type="button"
                onClick={() => setImageMode((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  imageMode
                    ? 'border-[#c96d1b] bg-[#c96d1b] text-white'
                    : 'border-[#eceae6] bg-[#fafaf9] text-zinc-700 hover:bg-stone-100'
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" /> {imageMode ? 'Image Mode On' : 'Generate Image'}
              </button>
              <button
                type="button"
                onClick={() => navigate('/voice')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#eceae6] bg-[#fafaf9] px-3 py-1.5 text-xs font-medium text-zinc-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 transition"
                title="Open real-time Voice Assistant"
              >
                <Mic className="h-3.5 w-3.5 text-amber-600" /> Voice
              </button>
              <button
                type="button"
                onClick={() => setUseKnowledge((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  useKnowledge
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-[#eceae6] bg-white text-zinc-400 hover:text-zinc-600'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" /> RAG {useKnowledge ? 'On' : 'Off'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {imageMode ? (
                <>
                  <select
                    value={imageRatio}
                    onChange={(e) => setImageRatio(e.target.value as ImageAspectRatio)}
                    aria-label="Select image aspect ratio"
                    className="rounded-lg border border-[#eceae6] bg-[#fafaf9] px-2 py-1.5 text-xs font-medium text-zinc-700 focus:border-amber-400 focus:outline-none"
                  >
                    <option value="1:1">1:1 Square</option>
                    <option value="16:9">16:9 Wide</option>
                    <option value="9:16">9:16 Story</option>
                    <option value="4:3">4:3 Photo</option>
                    <option value="3:4">3:4 Portrait</option>
                  </select>
                  <select
                    value={selectedImageProvider}
                    onChange={(e) => setSelectedImageProvider(e.target.value as ImageProviderId)}
                    aria-label="Select image provider"
                    className="rounded-lg border border-[#eceae6] bg-[#fafaf9] px-2.5 py-1.5 text-xs font-medium text-zinc-700 focus:border-amber-400 focus:outline-none"
                  >
                    <option value="auto">Auto (Best Free/Key)</option>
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
              ) : (
                <select
                  value={selectedProvider}
                  onChange={(e) =>
                    setSelectedProvider(e.target.value as 'auto' | 'gemini' | 'groq' | 'grok' | 'nvidia' | 'kimi' | 'openrouter' | 'openai')
                  }
                  aria-label="Select AI model provider"
                  className="rounded-lg border border-[#eceae6] bg-[#fafaf9] px-2.5 py-1.5 text-xs font-medium text-zinc-700 focus:border-amber-400 focus:outline-none"
                >
                  <option value="auto">Auto (Fallback)</option>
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
              )}

              {streaming ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-600 text-white hover:bg-rose-500 transition"
                  title="Stop generating"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!prompt.trim() && !pastedShot}
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-700 disabled:opacity-40 transition"
                  title="Send"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {uploadNote ? (
            <p
              className={`mt-2.5 text-[11px] font-medium ${
                uploadNote.startsWith('⚠️') ? 'text-rose-600' : 'text-emerald-700'
              }`}
            >
              {uploadNote}
            </p>
          ) : (
            <p className="mt-2.5 text-[10px] text-zinc-400">
              Tip: Take a screenshot and press <kbd className="rounded border border-stone-200 bg-stone-50 px-1 py-0.5 font-sans text-[10px] text-zinc-600">Ctrl+V</kbd> or drag &amp; drop an image right here.
            </p>
          )}
        </form>
      </div>

      {/* Bottom Template Chats Section */}
      {turns.length === 0 && (
        <section className="space-y-4">
          <h2 className="text-center text-base sm:text-lg font-bold tracking-tight text-zinc-900">
            Find Your Template Chats AI
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 max-w-4xl mx-auto">
            {TEMPLATE_CHATS.map(({ text, icon: Icon }) => (
              <button
                key={text}
                type="button"
                onClick={() => void runQuickAsk(text)}
                className="group omni-card rounded-2xl p-4 sm:p-5 text-left flex flex-col justify-between min-h-[126px] hover:border-amber-300 transition"
              >
                <p className="text-xs sm:text-[13px] font-medium text-zinc-700 leading-relaxed">{text}</p>
                <div className="mt-4 flex items-center justify-between">
                  <Icon className="h-4 w-4 text-zinc-500" />
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 text-white group-hover:bg-[#c96d1b] transition">
                    <Send className="h-3 w-3" />
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
