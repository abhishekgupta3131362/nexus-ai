import { useEffect, useRef, useState, type FormEvent } from 'react';
import { GitBranch, Loader2, Sparkles, Wand2 } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { MermaidDiagram } from '@/components/MermaidDiagram';
import { streamChatMessage } from '@/services/chatService';

const TEMPLATES: Array<{ id: string; label: string; code: string }> = [
  {
    id: 'flowchart',
    label: 'Flowchart',
    code: `flowchart TD
    A["Start"]:::startEnd --> B["Receive<br/>order"]:::process
    B --> C{"In<br/>stock?"}:::decision
    C -->|No| D["Restock<br/>item"]:::action
    C -->|Yes| E["Ship<br/>order"]:::action
    D --> F["End"]:::startEnd
    E --> F

    classDef startEnd fill:#b2f5ea,stroke:#047857,stroke-width:3px,color:#064e3b
    classDef process fill:#dbeafe,stroke:#1d4ed8,stroke-width:3px,color:#1e3a8a
    classDef decision fill:#fed7aa,stroke:#ea580c,stroke-width:3px,color:#7c2d12
    classDef action fill:#bbf7d0,stroke:#15803d,stroke-width:3px,color:#14532d
    linkStyle default stroke:#475569,stroke-width:2.5px`,
  },
  {
    id: 'sequence',
    label: 'Sequence',
    code: `sequenceDiagram
    actor User
    participant UI as RockAI Frontend
    participant API as Node Backend
    participant DB as Neon PostgreSQL
    participant LLM as Groq / Gemini

    User->>UI: Send Message
    UI->>API: POST /api/v1/chat/stream
    API->>DB: Save User Turn
    API->>LLM: Stream Tokens
    LLM-->>API: Token Chunks
    API-->>UI: SSE Events
    UI-->>User: Live Formatted Answer`,
  },
  {
    id: 'architecture',
    label: 'Architecture',
    code: `flowchart LR
    U["React + Vite UI"] --> B["Node.js API Gateway"]
    B --> P["Python FastAPI AI"]
    B --> N[("Neon PostgreSQL + pgvector")]
    B --> R[("Redis Cache")]
    P --> N
    P --> R
    P --> L["Groq / OpenRouter / Gemini"]`,
  },
  {
    id: 'er',
    label: 'ER Schema',
    code: `erDiagram
    ORGANIZATION ||--o{ DOCUMENT : owns
    ORGANIZATION ||--o{ GENERATED_IMAGE : saves
    USER ||--o{ CONVERSATION : starts
    CONVERSATION ||--o{ MESSAGE : contains
    MESSAGE ||--o{ MESSAGE_CITATION : cites
    DOCUMENT ||--o{ DOCUMENT_CHUNK : splits_into`,
  },
  {
    id: 'state',
    label: 'State Machine',
    code: `stateDiagram-v2
    [*] --> Queued
    Queued --> Planning
    Planning --> Researching
    Researching --> ApprovalNeeded : High Risk Action
    ApprovalNeeded --> Executing : Approved
    ApprovalNeeded --> Cancelled : Rejected
    Researching --> Synthesizing : Evidence Ready
    Executing --> Synthesizing
    Synthesizing --> Completed
    Completed --> [*]`,
  },
  {
    id: 'mindmap',
    label: 'Mindmap',
    code: `mindmap
  root((RockAI Platform))
    Knowledge RAG
      pgvector Search
      FTS Hybrid RRF
      Page Citations
    Autonomous Agents
      LangGraph Planner
      HITL Approvals
    Visual Studio
      Mermaid Diagrams
      Image Gallery
    Performance
      Direct Groq Stream
      Redis Caching`,
  },
  {
    id: 'class',
    label: 'Class Diagram',
    code: `classDiagram
    class LLMProvider {
      <<interface>>
      +generate()
      +stream()
    }
    class GroqProvider
    class GeminiProvider
    class OpenRouterProvider
    LLMProvider <|.. GroqProvider
    LLMProvider <|.. GeminiProvider
    LLMProvider <|.. OpenRouterProvider`,
  },
  {
    id: 'chart',
    label: 'XY Chart',
    code: `xychart-beta
    title "RockAI TTFT Speed (ms) — Lower is Faster"
    x-axis ["Cold Start", "RAG+Rewrite", "Cached RAG", "Direct Groq"]
    y-axis "Latency (ms)" 0 --> 30000
    bar [25000, 4200, 1100, 420]`,
  },
];

function extractMermaidCode(raw: string): string {
  const fenced = /```mermaid\s*([\s\S]*?)```/i.exec(raw);
  if (fenced?.[1]) return fenced[1].trim();
  const anyFence = /```\s*([\s\S]*?)```/.exec(raw);
  if (anyFence?.[1]) return anyFence[1].trim();
  return raw.trim();
}

export function DiagramsPage() {
  const location = useLocation();
  const incomingCode = (location.state as { code?: string } | null)?.code;

  const [code, setCode] = useState<string>(incomingCode || TEMPLATES[0].code);
  const [aiPrompt, setAiPrompt] = useState<string>('');
  const [generating, setGenerating] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (incomingCode) setCode(incomingCode);
  }, [incomingCode]);

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    const q = aiPrompt.trim();
    if (!q || generating) return;

    setGenerating(true);
    setError('');
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    let buffer = '';
    const prompt =
      `Generate ONLY a single valid, clean, color-coded Mermaid diagram code block (\`\`\`mermaid ... \`\`\`) for the request below. ` +
      `For flowcharts, use this exact vibrant style:\n` +
      `- Teal Start/End: classDef startEnd fill:#b2f5ea,stroke:#047857,stroke-width:3px,color:#064e3b\n` +
      `- Blue Process steps: classDef process fill:#dbeafe,stroke:#1d4ed8,stroke-width:3px,color:#1e3a8a\n` +
      `- Orange Decision diamonds {}: classDef decision fill:#fed7aa,stroke:#ea580c,stroke-width:3px,color:#7c2d12\n` +
      `- Green Actions/Outcomes: classDef action fill:#bbf7d0,stroke:#15803d,stroke-width:3px,color:#14532d\n` +
      `- Thick slate curved arrows: linkStyle default stroke:#475569,stroke-width:2.5px\n` +
      `Quote node labels containing parentheses/brackets (e.g. A["Label (Info)"]), keep node text short (use <br/> if needed for clean wrapping), avoid other HTML tags, and return NO extra commentary.\n\nRequest: ${q}`;

    try {
      await streamChatMessage(
        {
          content: prompt,
          mode: 'keyword',
          allowGeneralKnowledge: true,
          provider: 'auto',
        },
        controller.signal,
        {
          onToken: (delta) => {
            buffer += delta;
          },
          onCompleted: (done) => {
            const extracted = extractMermaidCode(done.content || buffer);
            if (extracted) {
              setCode(extracted);
              setAiPrompt('');
            } else {
              setError('AI did not return Mermaid code. Please try rephrasing.');
            }
          },
          onError: (msg) => setError(msg),
        },
      );
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-900">Diagram Studio</h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
              <GitBranch className="h-3 w-3" /> Mermaid • Free &amp; Open Source
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Generate flowcharts, sequence diagrams, ER schemas, architectures, mindmaps &amp; export crisp vector SVG or 2× PNG.
          </p>
        </div>
      </div>

      {/* AI Generator Bar */}
      <form onSubmit={(e) => void handleGenerate(e)} className="omni-card rounded-2xl p-4 flex flex-wrap items-center gap-2.5">
        <Sparkles className="h-4 w-4 text-amber-600 shrink-0" />
        <input
          value={aiPrompt}
          onChange={(e) => setAiPrompt(e.target.value)}
          placeholder='Describe any diagram (e.g. "JWT login + Redis cache flowchart", "E-commerce checkout sequence")…'
          className="flex-1 min-w-[240px] bg-transparent text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!aiPrompt.trim() || generating}
          className="inline-flex items-center gap-1.5 rounded-full omni-accent-btn px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
        >
          {generating ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Drawing…
            </>
          ) : (
            <>
              <Wand2 className="h-3.5 w-3.5" /> Generate with AI
            </>
          )}
        </button>
      </form>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Template Chips */}
      <div className="flex flex-wrap gap-2">
        {TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            onClick={() => {
              setCode(tpl.code);
              setError('');
            }}
            className="rounded-full border border-[#eceae6] bg-white px-3 py-1 text-xs font-medium text-zinc-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 transition"
          >
            {tpl.label}
          </button>
        ))}
      </div>

      {/* Split Editor + Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-5 omni-card rounded-2xl overflow-hidden flex flex-col">
          <div className="flex items-center justify-between border-b border-stone-100 bg-[#fafaf9] px-4 py-2.5">
            <span className="text-xs font-semibold text-zinc-700">Mermaid Source Code</span>
            <span className="text-[10px] text-zinc-400">Live updates as you type</span>
          </div>
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            spellCheck={false}
            rows={18}
            className="w-full resize-y bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-amber-100 focus:outline-none"
          />
        </div>

        <div className="lg:col-span-7">
          <MermaidDiagram code={code} hideStudioLink />
        </div>
      </div>
    </div>
  );
}
