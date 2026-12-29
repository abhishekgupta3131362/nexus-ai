import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { GitBranch, Layers, Loader2, PenTool, Sparkles, Wand2, Workflow } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { KROKI_ENGINES, KrokiDiagram, type KrokiEngineId } from '@/components/KrokiDiagram';
import { MermaidDiagram } from '@/components/MermaidDiagram';
import { streamChatMessage } from '@/services/chatService';

const ExcalidrawCanvas = lazy(() => import('@/components/ExcalidrawCanvas'));
const ReactFlowCanvas = lazy(() => import('@/components/ReactFlowCanvas'));

type StudioTab = 'mermaid' | 'kroki' | 'excalidraw' | 'reactflow';

const MERMAID_TEMPLATES: Array<{ id: string; label: string; code: string }> = [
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
    Autonomous Agents
      LangGraph Planner
      HITL Approvals
    Visual Studio
      Mermaid + Kroki
      Excalidraw + React Flow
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

const KROKI_SAMPLES: Partial<Record<KrokiEngineId, string>> = {
  d2: `direction: down
start: Start {
  style.fill: "#b2f5ea"
  style.stroke: "#047857"
  style.stroke-width: 3
}
receive: Receive order {
  style.fill: "#dbeafe"
  style.stroke: "#1d4ed8"
  style.stroke-width: 3
}
stock: In stock? {
  shape: diamond
  style.fill: "#fed7aa"
  style.stroke: "#ea580c"
  style.stroke-width: 3
}
restock: Restock item {
  style.fill: "#bbf7d0"
  style.stroke: "#15803d"
  style.stroke-width: 3
}
ship: Ship order {
  style.fill: "#bbf7d0"
  style.stroke: "#15803d"
  style.stroke-width: 3
}
end: End {
  style.fill: "#b2f5ea"
  style.stroke: "#047857"
  style.stroke-width: 3
}

start -> receive -> stock
stock -> restock: No
stock -> ship: Yes
restock -> end
ship -> end`,
  plantuml: `@startuml
skinparam roundcorner 12
skinparam shadowing false
actor User
participant "RockAI UI" as UI #dbeafe
participant "Node API" as API #fed7aa
database "Neon + Redis" as DB #bbf7d0

User -> UI: Ask question
UI -> API: POST /chat/stream
API -> DB: Check cache
API --> UI: Stream tokens (< 0.5s)
@enduml`,
  graphviz: `digraph G {
  bgcolor="#f6f7f9"
  node [shape=box, style="rounded,filled", penwidth=3, fontname="Inter"]
  Start [fillcolor="#b2f5ea", color="#047857"]
  Receive [label="Receive order", fillcolor="#dbeafe", color="#1d4ed8"]
  Stock [label="In stock?", shape=diamond, fillcolor="#fed7aa", color="#ea580c"]
  Restock [label="Restock item", fillcolor="#bbf7d0", color="#15803d"]
  Ship [label="Ship order", fillcolor="#bbf7d0", color="#15803d"]
  End [fillcolor="#b2f5ea", color="#047857"]
  Start -> Receive -> Stock
  Stock -> Restock [label="No"]
  Stock -> Ship [label="Yes"]
  Restock -> End
  Ship -> End
}`,
  svgbob: `   +-------+      +---------------+      +--------+
   | User  | ---> | RockAI Engine | ---> | Output |
   +-------+      +---------------+      +--------+
                          |
                          v
                   +-------------+
                   | Neon / Redis|
                   +-------------+`,
  nomnoml: `[<start> Start] -> [Receive order]
[Receive order] -> [<choice> In stock?]
[In stock?] No -> [Restock item]
[In stock?] Yes -> [Ship order]
[Restock item] -> [<end> End]
[Ship order] -> [<end> End]`,
};

function extractCodeBlock(raw: string, preferLang: string): string {
  const exact = new RegExp(`\`\`\`${preferLang}\\s*([\\s\\S]*?)\`\`\``, 'i').exec(raw);
  if (exact?.[1]) return exact[1].trim();
  const anyFence = /```[\w-]*\s*([\s\S]*?)```/.exec(raw);
  if (anyFence?.[1]) return anyFence[1].trim();
  return raw.trim();
}

export function DiagramsPage() {
  const location = useLocation();
  const incomingCode = (location.state as { code?: string } | null)?.code;

  const [tab, setTab] = useState<StudioTab>('mermaid');
  const [mermaidCode, setMermaidCode] = useState<string>(incomingCode || MERMAID_TEMPLATES[0].code);
  const [krokiEngine, setKrokiEngine] = useState<KrokiEngineId>('d2');
  const [krokiCode, setKrokiCode] = useState<string>(KROKI_SAMPLES.d2 ?? '');

  const [aiPrompt, setAiPrompt] = useState<string>('');
  const [generating, setGenerating] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (incomingCode) {
      setTab('mermaid');
      setMermaidCode(incomingCode);
    }
  }, [incomingCode]);

  function handleEngineChange(next: KrokiEngineId) {
    setKrokiEngine(next);
    if (KROKI_SAMPLES[next]) {
      setKrokiCode(KROKI_SAMPLES[next]!);
    }
  }

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    const q = aiPrompt.trim();
    if (!q || generating) return;

    setGenerating(true);
    setError('');
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const targetLang = tab === 'kroki' ? krokiEngine : 'mermaid';
    const prompt =
      tab === 'kroki'
        ? `Generate ONLY a single valid \`\`\`${krokiEngine} ... \`\`\` diagram code block for Kroki rendering. No commentary before or after.\n\nRequest: ${q}`
        : `Generate ONLY a single valid, clean, color-coded Mermaid diagram code block (\`\`\`mermaid ... \`\`\`) for the request below. ` +
          `For flowcharts, use this exact vibrant style:\n` +
          `- Teal Start/End: classDef startEnd fill:#b2f5ea,stroke:#047857,stroke-width:3px,color:#064e3b\n` +
          `- Blue Process steps: classDef process fill:#dbeafe,stroke:#1d4ed8,stroke-width:3px,color:#1e3a8a\n` +
          `- Orange Decision diamonds {}: classDef decision fill:#fed7aa,stroke:#ea580c,stroke-width:3px,color:#7c2d12\n` +
          `- Green Actions/Outcomes: classDef action fill:#bbf7d0,stroke:#15803d,stroke-width:3px,color:#14532d\n` +
          `- Thick slate curved arrows: linkStyle default stroke:#475569,stroke-width:2.5px\n` +
          `Quote labels containing parentheses/brackets (e.g. A["Label (Info)"]), keep node text short, and return NO extra commentary.\n\nRequest: ${q}`;

    let buffer = '';
    try {
      await streamChatMessage(
        { content: prompt, mode: 'keyword', allowGeneralKnowledge: true, provider: 'auto' },
        controller.signal,
        {
          onToken: (delta) => {
            buffer += delta;
          },
          onCompleted: (done) => {
            const extracted = extractCodeBlock(done.content || buffer, targetLang);
            if (!extracted) {
              setError(`AI did not return ${targetLang} code. Please try rephrasing.`);
              return;
            }
            if (tab === 'kroki') setKrokiCode(extracted);
            else setMermaidCode(extracted);
            setAiPrompt('');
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
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-900">Diagram Studio</h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
              Free &amp; Open-Source • 4 Engines
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Mermaid flowcharts, Kroki (20+ languages incl. D2, PlantUML, Graphviz), Excalidraw whiteboard &amp; React Flow interactive builder — lazy-loaded for maximum speed.
          </p>
        </div>
      </div>

      {/* 4-Engine Switcher Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'mermaid' as const, label: 'Mermaid', icon: GitBranch, note: 'Flowcharts' },
          { id: 'kroki' as const, label: 'Kroki (20+)', icon: Layers, note: 'D2 / PlantUML / DOT' },
          { id: 'excalidraw' as const, label: 'Excalidraw', icon: PenTool, note: 'Hand-drawn' },
          { id: 'reactflow' as const, label: 'React Flow', icon: Workflow, note: 'Drag & Drop' },
        ].map(({ id, label, icon: Icon, note }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setError('');
              }}
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                active
                  ? 'border-[#c96d1b] bg-[#c96d1b] text-white shadow-sm'
                  : 'border-[#eceae6] bg-white text-zinc-700 hover:border-amber-300 hover:bg-amber-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
              <span className={`text-[10px] font-normal ${active ? 'text-amber-100' : 'text-zinc-400'}`}>
                {note}
              </span>
            </button>
          );
        })}
      </div>

      {/* AI Generator Bar (for text-to-diagram engines) */}
      {(tab === 'mermaid' || tab === 'kroki') && (
        <form onSubmit={(e) => void handleGenerate(e)} className="omni-card rounded-2xl p-4 flex flex-wrap items-center gap-2.5">
          <Sparkles className="h-4 w-4 text-amber-600 shrink-0" />
          <input
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder={
              tab === 'kroki'
                ? `Describe a ${krokiEngine.toUpperCase()} diagram to generate with AI…`
                : 'Describe any flowchart or diagram (e.g. "Order fulfillment flowchart", "JWT login sequence")…'
            }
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
      )}

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* TAB: MERMAID */}
      {tab === 'mermaid' && (
        <>
          <div className="flex flex-wrap gap-2">
            {MERMAID_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setMermaidCode(tpl.code);
                  setError('');
                }}
                className="rounded-full border border-[#eceae6] bg-white px-3 py-1 text-xs font-medium text-zinc-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 transition"
              >
                {tpl.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-5 omni-card rounded-2xl overflow-hidden flex flex-col">
              <div className="flex items-center justify-between border-b border-stone-100 bg-[#fafaf9] px-4 py-2.5">
                <span className="text-xs font-semibold text-zinc-700">Mermaid Source Code</span>
                <span className="text-[10px] text-zinc-400">Live updates</span>
              </div>
              <textarea
                value={mermaidCode}
                onChange={(e) => setMermaidCode(e.target.value)}
                spellCheck={false}
                rows={18}
                className="w-full resize-y bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-amber-100 focus:outline-none"
              />
            </div>

            <div className="lg:col-span-7">
              <MermaidDiagram code={mermaidCode} hideStudioLink />
            </div>
          </div>
        </>
      )}

      {/* TAB: KROKI */}
      {tab === 'kroki' && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-zinc-500">Engine:</span>
            <select
              value={krokiEngine}
              onChange={(e) => handleEngineChange(e.target.value as KrokiEngineId)}
              className="rounded-xl border border-[#eceae6] bg-white px-3 py-1.5 text-xs font-semibold text-zinc-800 focus:border-amber-400 focus:outline-none"
            >
              {KROKI_ENGINES.map((eng) => (
                <option key={eng.id} value={eng.id}>
                  {eng.label}
                </option>
              ))}
            </select>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(KROKI_SAMPLES) as KrokiEngineId[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleEngineChange(key)}
                  className="rounded-full border border-[#eceae6] bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800"
                >
                  {key.toUpperCase()} sample
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-5 omni-card rounded-2xl overflow-hidden flex flex-col">
              <div className="flex items-center justify-between border-b border-stone-100 bg-[#fafaf9] px-4 py-2.5">
                <span className="text-xs font-semibold text-zinc-700">{krokiEngine.toUpperCase()} Source</span>
                <span className="text-[10px] text-zinc-400">Rendered via free kroki.io</span>
              </div>
              <textarea
                value={krokiCode}
                onChange={(e) => setKrokiCode(e.target.value)}
                spellCheck={false}
                rows={18}
                className="w-full resize-y bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-teal-100 focus:outline-none"
              />
            </div>

            <div className="lg:col-span-7">
              <KrokiDiagram engine={krokiEngine} code={krokiCode} />
            </div>
          </div>
        </>
      )}

      {/* TAB: EXCALIDRAW (lazy-loaded!) */}
      {tab === 'excalidraw' && (
        <Suspense
          fallback={
            <div className="omni-card flex h-[480px] items-center justify-center gap-2 rounded-2xl text-sm text-zinc-500">
              <Loader2 className="h-5 w-5 animate-spin text-amber-600" /> Loading Excalidraw whiteboard…
            </div>
          }
        >
          <ExcalidrawCanvas />
        </Suspense>
      )}

      {/* TAB: REACT FLOW (lazy-loaded!) */}
      {tab === 'reactflow' && (
        <Suspense
          fallback={
            <div className="omni-card flex h-[480px] items-center justify-center gap-2 rounded-2xl text-sm text-zinc-500">
              <Loader2 className="h-5 w-5 animate-spin text-amber-600" /> Loading React Flow interactive builder…
            </div>
          }
        >
          <ReactFlowCanvas />
        </Suspense>
      )}
    </div>
  );
}
