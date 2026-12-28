import { useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Activity,
  Bot,
  CheckCircle2,
  ChevronRight,
  Clock,
  Code2,
  Compass,
  Crown,
  Database,
  FileText,
  FolderOpen,
  Globe,
  Lightbulb,
  Loader2,
  Paperclip,
  Search,
  Send,
  Sparkles,
  Upload,
  Wrench,
  Zap,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/contexts/authStore';
import { useUiStore } from '@/contexts/uiStore';
import { apiClient } from '@/services/apiClient';
import { listConversations, streamChatMessage } from '@/services/chatService';
import { listDocuments, uploadDocument } from '@/services/documentService';
import type { MessageCitationItem } from '@/types/chat';

const QUICK_PROMPTS = [
  { label: 'Summarize a PDF', prompt: 'Summarize the key points from my uploaded documents.', icon: FileText, color: 'text-cyan-300' },
  { label: 'Explain a concept', prompt: 'Explain how Retrieval-Augmented Generation (RAG) works simply.', icon: Lightbulb, color: 'text-amber-300' },
  { label: 'Write code', prompt: 'Write a clean TypeScript helper for exponential backoff retries.', icon: Code2, color: 'text-blue-300' },
  { label: 'Research topic', prompt: 'Research best practices for securing multi-tenant SaaS APIs.', icon: Search, color: 'text-purple-300' },
  { label: 'Plan a project', prompt: 'Create a 4-week roadmap to launch an enterprise AI assistant.', icon: Compass, color: 'text-emerald-300' },
];

export function DashboardPage() {
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const { user } = useAuthStore();
  const { agentActivity, setAgentActivity, topRagSource, setTopRagSource } = useUiStore();

  const [prompt, setPrompt] = useState('');
  const [useKnowledge, setUseKnowledge] = useState(true);
  const [mode, setMode] = useState<'hybrid' | 'semantic' | 'keyword'>('hybrid');
  const [streaming, setStreaming] = useState(false);
  const [answer, setAnswer] = useState('');
  const [citations, setCitations] = useState<MessageCitationItem[]>([]);
  const [uploadNote, setUploadNote] = useState('');

  const docsQuery = useQuery({
    queryKey: ['documents-summary'],
    queryFn: () => listDocuments({ page: 1, limit: 5 }),
  });
  const convsQuery = useQuery({
    queryKey: ['conversations'],
    queryFn: listConversations,
  });
  const wfQuery = useQuery({
    queryKey: ['workflows-summary'],
    queryFn: async () => {
      const { data } = await apiClient.get<{ data: Array<{ id: string }> }>('/workflows');
      return data.data;
    },
  });

  const firstName = (user?.name ?? 'Rockstar').split(' ')[0];
  const latestDoc = docsQuery.data?.data[0];

  async function runQuickAsk(text: string) {
    const q = text.trim();
    if (!q || streaming) return;
    setPrompt('');
    setAnswer('');
    setCitations([]);
    setStreaming(true);
    setAgentActivity({ searching: 'active', retrieving: 'idle', generating: 'idle' });

    const controller = new AbortController();
    try {
      await streamChatMessage(
        { content: q, mode, allowGeneralKnowledge: true },
        controller.signal,
        {
          onStatus: (msg) => {
            if (msg.toLowerCase().includes('searching')) {
              setAgentActivity({ searching: 'done', retrieving: 'active', generating: 'idle' });
            } else {
              setAgentActivity({ searching: 'done', retrieving: 'done', generating: 'active' });
            }
          },
          onToken: (delta) => {
            setAgentActivity({ searching: 'done', retrieving: 'done', generating: 'active' });
            setAnswer((prev) => prev + delta);
          },
          onCitation: (cite) => {
            setCitations((prev) => [...prev, cite]);
          },
          onCompleted: (done) => {
            setAnswer(done.content);
            setCitations(done.citations ?? []);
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
            setAnswer(`⚠️ ${err}`);
            setAgentActivity({ searching: 'idle', retrieving: 'idle', generating: 'idle' });
          },
        },
      );
    } finally {
      setStreaming(false);
    }
  }

  async function handleQuickUpload(file: File | undefined) {
    if (!file) return;
    setUploadNote(`Uploading ${file.name}…`);
    try {
      await uploadDocument(file, { name: file.name });
      setUploadNote(`Uploaded "${file.name}" — indexing into pgvector!`);
      void docsQuery.refetch();
    } catch {
      setUploadNote(`Could not upload "${file.name}".`);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void runQuickAsk(prompt);
  }

  const displayedSource = topRagSource ?? (latestDoc ? { title: latestDoc.name, relevance: 92 } : null);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[1fr_290px] gap-6 max-w-[1440px] mx-auto">
      {/* CENTER COLUMN */}
      <div className="space-y-6 min-w-0">
        {/* Hero */}
        <section className="flex flex-col sm:flex-row items-center justify-center gap-6 pt-3 pb-1 text-center sm:text-left">
          <div className="relative flex h-28 w-28 sm:h-32 sm:w-32 shrink-0 items-center justify-center rounded-full">
            <div className="absolute inset-0 rounded-full bg-gradient-to-tr from-cyan-500/40 via-blue-500/30 to-purple-500/40 blur-2xl animate-pulse" />
            <div className="relative flex h-24 w-24 items-center justify-center rounded-full border border-cyan-400/50 bg-[#070d24]/90 shadow-[0_0_35px_rgba(56,189,248,0.45)]">
              <Sparkles className="h-12 w-12 text-cyan-300 drop-shadow-[0_0_12px_rgba(56,189,248,0.9)]" />
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-xl sm:text-2xl font-medium text-white">Hey {firstName}! 👋</p>
            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white">
              I&apos;m{' '}
              <span className="italic bg-gradient-to-r from-cyan-300 via-blue-400 to-purple-400 bg-clip-text text-transparent">
                Abhi the Rockstar
              </span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 max-w-xl">
              Your intelligent RAG-based AI assistant, powered by advanced AI. Ask anything, explore knowledge, and get accurate answers with sources!
            </p>
          </div>
        </section>

        {/* Quick Prompt Pills */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {QUICK_PROMPTS.map(({ label, prompt: p, icon: Icon, color }) => (
            <button
              key={label}
              type="button"
              onClick={() => void runQuickAsk(p)}
              className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-[#0c1330]/90 px-4 py-2 text-xs font-medium text-slate-200 hover:border-cyan-400/60 hover:bg-indigo-600/20 transition"
            >
              <Icon className={`h-3.5 w-3.5 ${color}`} />
              {label}
            </button>
          ))}
        </div>

        {/* Glowing Composer Box */}
        <form onSubmit={handleSubmit} className="composer-glow rounded-2xl p-4 shadow-[0_0_40px_rgba(99,102,241,0.22)]">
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
            placeholder="Ask me anything..."
            className="w-full resize-none bg-transparent text-sm sm:text-base text-white placeholder:text-slate-400 focus:outline-none"
          />

          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.docx,.txt,.csv,.md,.json,.png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => void handleQuickUpload(e.target.files?.[0])}
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 hover:text-cyan-300 transition"
              >
                <Paperclip className="h-3.5 w-3.5" /> Attach
              </button>
              <button
                type="button"
                onClick={() => navigate('/agents')}
                className="inline-flex items-center gap-1.5 hover:text-cyan-300 transition"
              >
                <Globe className="h-3.5 w-3.5" /> Search Web
              </button>
              <button
                type="button"
                onClick={() => setUseKnowledge((v) => !v)}
                className={`inline-flex items-center gap-1.5 transition ${
                  useKnowledge ? 'text-cyan-300' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                <Database className="h-3.5 w-3.5" /> My Knowledge
              </button>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as 'hybrid' | 'semantic' | 'keyword')}
                className="rounded-full border border-purple-500/40 bg-purple-950/50 px-3 py-1.5 text-xs font-medium text-purple-200 focus:outline-none"
              >
                <option value="hybrid">Gemini 3.5 • Hybrid</option>
                <option value="semantic">Gemini 3.5 • Vector</option>
                <option value="keyword">Gemini 3.5 • Keyword</option>
              </select>
              <button
                type="submit"
                disabled={streaming || !prompt.trim()}
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-tr from-blue-500 to-cyan-400 text-white shadow-[0_0_16px_rgba(56,189,248,0.5)] hover:brightness-110 disabled:opacity-50"
                title="Send"
              >
                {streaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {uploadNote && <p className="mt-2 text-[11px] text-emerald-300">{uploadNote}</p>}
        </form>

        {/* Live Answer Output Card (appears immediately when asking from Home) */}
        {(answer || streaming) && (
          <div className="glass-card rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300">
                <Sparkles className="h-3.5 w-3.5" /> Abhi the Rockstar
              </span>
              <button
                type="button"
                onClick={() => navigate('/chat')}
                className="text-[11px] text-indigo-300 hover:underline"
              >
                Open full chat →
              </button>
            </div>
            <div className="prose prose-invert prose-sm max-w-none leading-relaxed space-y-2 [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:my-1 [&_strong]:text-white">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{answer || 'Thinking…'}</ReactMarkdown>
            </div>
            {citations.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-800">
                {citations.map((c) => (
                  <span
                    key={c.citationIndex}
                    className="rounded-full border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] text-indigo-300"
                  >
                    [{c.citationIndex}] {c.documentName} p.{c.pageNumber}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Your Smart Workspace */}
        <section className="glass-card rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-purple-500/20">
                <Sparkles className="h-3.5 w-3.5 text-purple-300" />
              </span>
              <h2 className="text-sm font-bold text-white">Your Smart Workspace</h2>
            </div>
            <button
              type="button"
              onClick={() => navigate('/knowledge')}
              className="text-xs text-indigo-300 hover:text-white"
            >
              View all →
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="rounded-xl border border-purple-500/20 bg-[#0a1026]/90 p-4 flex flex-col justify-between gap-3">
              <div>
                <FolderOpen className="h-5 w-5 text-purple-400 mb-2" />
                <p className="text-sm font-semibold text-white">Knowledge Base</p>
                <p className="text-xs text-slate-400">
                  {docsQuery.data?.pagination.total ?? 0} Documents
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/knowledge')}
                className="w-full rounded-lg border border-slate-700 bg-slate-800/70 py-1.5 text-xs font-medium text-slate-200 hover:bg-indigo-600/30 hover:border-indigo-500"
              >
                Manage →
              </button>
            </div>

            <div className="rounded-xl border border-emerald-500/20 bg-[#0a1026]/90 p-4 flex flex-col justify-between gap-3">
              <div>
                <CheckCircle2 className="h-5 w-5 text-emerald-400 mb-2" />
                <p className="text-sm font-semibold text-white">Tasks Today</p>
                <p className="text-xs text-slate-400">
                  {wfQuery.data?.length ?? 0} Active Workflows
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/workflows')}
                className="w-full rounded-lg border border-slate-700 bg-slate-800/70 py-1.5 text-xs font-medium text-slate-200 hover:bg-emerald-600/20 hover:border-emerald-500"
              >
                View →
              </button>
            </div>

            <div className="rounded-xl border border-cyan-500/20 bg-[#0a1026]/90 p-4 flex flex-col justify-between gap-3">
              <div>
                <Zap className="h-5 w-5 text-cyan-400 mb-2" />
                <p className="text-sm font-semibold text-white">Tools Available</p>
                <p className="text-xs text-slate-400">RAG • Vision • Agents</p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/agents')}
                className="w-full rounded-lg border border-slate-700 bg-slate-800/70 py-1.5 text-xs font-medium text-slate-200 hover:bg-cyan-600/20 hover:border-cyan-500"
              >
                Explore →
              </button>
            </div>

            <div className="rounded-xl border border-indigo-500/20 bg-[#0a1026]/90 p-4 flex flex-col justify-between gap-3">
              <div>
                <Clock className="h-5 w-5 text-purple-300 mb-2" />
                <p className="text-sm font-semibold text-white">Chat History</p>
                <p className="text-xs text-slate-400">
                  {convsQuery.data?.length ?? 0} Conversations
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/chat')}
                className="w-full rounded-lg border border-slate-700 bg-slate-800/70 py-1.5 text-xs font-medium text-slate-200 hover:bg-indigo-600/30 hover:border-indigo-500"
              >
                View →
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* RIGHT TELEMETRY PANEL */}
      <aside className="space-y-4">
        {/* RAG Sources */}
        <div className="glass-card rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
              <Sparkles className="h-3.5 w-3.5 text-emerald-400" /> RAG Sources
            </span>
            <span className="text-[11px] font-medium text-emerald-400">● Active</span>
          </div>
          {displayedSource ? (
            <button
              type="button"
              onClick={() => navigate('/knowledge')}
              className="w-full flex items-center gap-3 rounded-xl border border-slate-800 bg-[#080d20] p-2.5 text-left hover:border-indigo-500/50 transition"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-500/20 text-[10px] font-bold text-rose-300">
                DOC
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-white truncate">{displayedSource.title}</p>
                <p className="text-[11px] text-slate-400">Relevance: {displayedSource.relevance}%</p>
              </div>
              <ChevronRight className="h-4 w-4 text-slate-500" />
            </button>
          ) : (
            <p className="text-xs text-slate-500">Upload a file to activate RAG sources.</p>
          )}
        </div>

        {/* Agent Activity */}
        <div className="glass-card rounded-2xl p-4 space-y-3">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
            <Activity className="h-3.5 w-3.5 text-cyan-400" /> Agent Activity
          </span>
          <div className="space-y-2.5 text-xs">
            {[
              { label: 'Searching your knowledge…', state: agentActivity.searching },
              { label: 'Retrieving relevant chunks…', state: agentActivity.retrieving },
              { label: 'Generating response…', state: agentActivity.generating },
            ].map((item) => (
              <div key={item.label} className="flex items-center gap-2.5 text-slate-300">
                {item.state === 'done' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : item.state === 'active' ? (
                  <Loader2 className="h-4 w-4 text-cyan-400 animate-spin shrink-0" />
                ) : (
                  <span className="h-4 w-4 rounded-full border border-slate-600 shrink-0" />
                )}
                <span>{item.label}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Powerful Features */}
        <div className="glass-card rounded-2xl p-4 space-y-3 relative overflow-hidden">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
            <Crown className="h-3.5 w-3.5 text-amber-300" /> Powerful Features
          </span>
          <div className="flex items-end justify-between gap-2">
            <ul className="space-y-1.5 text-[11px] text-slate-300">
              {['RAG with Sources', 'Multi-Tool Support', 'Chat Memory', 'Vision OCR', 'HITL Approvals'].map((f) => (
                <li key={f} className="flex items-center gap-1.5">
                  <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
                  {f}
                </li>
              ))}
            </ul>
            <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl border border-cyan-400/35 bg-gradient-to-tr from-indigo-900/70 via-blue-900/50 to-purple-900/60 shadow-[0_0_24px_rgba(56,189,248,0.3)]">
              <Bot className="h-10 w-10 text-cyan-300" />
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/agents')}
            className="text-[11px] font-medium text-cyan-300 hover:underline"
          >
            Explore More →
          </button>
        </div>

        {/* Quick Actions */}
        <div className="glass-card rounded-2xl p-4 space-y-3">
          <p className="text-xs font-semibold text-white">Quick Actions</p>
          <div className="grid grid-cols-4 gap-2 text-center">
            {[
              { label: 'Upload File', icon: Upload, onClick: () => fileRef.current?.click(), color: 'text-indigo-300' },
              { label: 'RAG Chat', icon: Search, onClick: () => navigate('/chat'), color: 'text-cyan-300' },
              { label: 'New Agent', icon: Bot, onClick: () => navigate('/agents'), color: 'text-emerald-300' },
              { label: 'Open Tools', icon: Wrench, onClick: () => navigate('/workflows'), color: 'text-purple-300' },
            ].map(({ label, icon: Icon, onClick, color }) => (
              <button
                key={label}
                type="button"
                onClick={onClick}
                className="flex flex-col items-center gap-1.5 rounded-xl border border-slate-800 bg-[#080d20] p-2 hover:border-indigo-500/50 transition"
              >
                <Icon className={`h-4 w-4 ${color}`} />
                <span className="text-[10px] leading-tight text-slate-300">{label}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
