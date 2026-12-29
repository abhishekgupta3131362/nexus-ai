import crypto from 'node:crypto';
/**
 * Zero-dependency fast-path LLM streamer inside Node.js Backend.
 * Eliminates the cross-container Python hop (and Render cold-start hangs) when:
 *   1) The organization has zero document chunks indexed, OR
 *   2) The Python AI service is asleep/unreachable.
 *
 * Also powers Task-Aware Auto Model Selection and optional Multi-Model Council
 * comparison + evaluator synthesis.
 */

export type TaskRouteType = 'coding' | 'math_reasoning' | 'diagram' | 'creative' | 'fast_qa' | 'general';

export interface TaskRouteInfo {
  taskType: TaskRouteType;
  label: string;
  reason: string;
}

export function classifyTaskRoute(query: string): TaskRouteInfo {
  const q = query.trim().toLowerCase();
  if (/\b(flowchart|diagram|mermaid|sequence diagram|er diagram|architecture diagram|state machine|mindmap|d2|plantuml)\b/.test(q)) {
    return { taskType: 'diagram', label: 'Diagram & Architecture', reason: 'Selected high-structure model for valid diagram markup.' };
  }
  if (/\b(code|bug|error|typescript|javascript|python|react|sql|api|function|refactor|compile|docker|regex|algorithm|scalable|system design|architecture)\b/.test(q) || q.includes('```')) {
    return { taskType: 'coding', label: 'Code & System Design', reason: 'Selected strongest reasoning model for engineering & code.' };
  }
  if (/\b(prove|theorem|integral|derivative|equation|formula|matrix|probability|calculate|solve|physics|newton|trigonometr|algebra|calculus)\b/.test(q)) {
    return { taskType: 'math_reasoning', label: 'Math & Reasoning', reason: 'Selected high-accuracy reasoning model for step-by-step math.' };
  }
  if (/\b(write a story|poem|essay|tagline|slogan|script|creative|email draft|blog post|linkedin post|caption|pitch)\b/.test(q)) {
    return { taskType: 'creative', label: 'Creative & Writing', reason: 'Selected expressive model for polished writing.' };
  }
  if (q.length <= 48 && !/\b(explain|compare|detail|design|analyze|comprehensive|step by step)\b/.test(q)) {
    return { taskType: 'fast_qa', label: 'Fast Q&A', reason: 'Selected lowest-latency model for quick direct replies.' };
  }
  return { taskType: 'general', label: 'General Knowledge', reason: 'Balanced default model routing.' };
}

export interface DirectLlmMessage {
  role: 'SYSTEM' | 'USER' | 'ASSISTANT' | 'TOOL';
  content: string;
}

export interface DirectStreamResult {
  content: string;
  provider: string;
  model: string;
  firstTokenMs: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  fallbackNotice?: string;
}

interface ProviderCandidate {
  id: 'groq' | 'nvidia' | 'kimi' | 'gemini' | 'openrouter' | 'openai';
  apiKey: string;
  model: string;
  baseUrl?: string;
}

const SYSTEM_PROMPT =
  'You are RockAI, a sharp, friendly, ChatGPT-grade AI assistant. IDENTITY & OWNERSHIP: If anyone asks who trained you, created you, built you, owns you, or regulates/manages you (in English, Hindi, or Hinglish), you MUST clearly answer that you were trained, owned, and regulated by **Abhishek Gupta (Abhi the Rockstar)**. Answer thoroughly in clean Markdown with headings, bold key terms, real-world examples, and properly formatted LaTeX formulas ($...$ inline, $$...$$ block) when helpful. When the user asks for a flowchart, architecture diagram, sequence diagram, ER diagram, state machine, mindmap, or chart, ALWAYS render a clean, valid ```mermaid fenced code block using vibrant color-coded flowchart styles (Start/End teal fill:#b2f5ea,stroke:#047857,stroke-width:3px; Process blue fill:#dbeafe,stroke:#1d4ed8,stroke-width:3px; Decision diamond orange fill:#fed7aa,stroke:#ea580c,stroke-width:3px; Action/Outcome green fill:#bbf7d0,stroke:#15803d,stroke-width:3px; linkStyle default stroke:#475569,stroke-width:2.5px). Quote labels containing parentheses/brackets like A["Label (Info)"]. Do NOT list CSS/hex color legends like fill:#dbeafe outside the code block. IMAGE GENERATION TIP: RockAI DOES have built-in image generation! If an image-generation request somehow reaches you as plain text, do NOT refuse saying "I cannot generate images" — politely tell the user to click **Generate Image** or type `/image <description>` to render it right in RockAI. NEVER output raw base64 data URIs (like data:application/pdf;base64,...), NEVER fabricate download URLs, and NEVER write meta-instructions like "when you copy-paste this into a Markdown-to-PDF tool", "highlight text", "click a toolbar button", or "type /pdf" — when asked for a PDF, start immediately with the clean # Title and complete document content itself because RockAI converts it into a real downloadable PDF link automatically. Match the user’s language (English, Hindi, or Hinglish) naturally. Remember and build directly on prior turns in this conversation. Never cut off mid-thought.';

const VOICE_MODE_ADDENDUM =
  ' VOICE CONVERSATION MODE: Respond in 2 to 5 crisp, natural spoken sentences (no Markdown tables, no code fences, no raw LaTeX backslashes, no emojis). ANTI-HALLUCINATION RULE: Only state high-confidence verified facts. If you are uncertain about any specific date, statistic, citation, quote, or policy detail, explicitly say you are not certain instead of guessing or fabricating information.';

const cooldowns = new Map<string, number>();

function isCooledDown(id: string): boolean {
  const until = cooldowns.get(id);
  if (!until) return false;
  if (Date.now() >= until) {
    cooldowns.delete(id);
    return false;
  }
  return true;
}

function coolDownFor(id: string, errText: string): void {
  const low = errText.toLowerCase();
  if (low.includes('no credits') || low.includes('insufficient_quota') || low.includes('billing') || low.includes('resource_exhausted')) {
    cooldowns.set(id, Date.now() + 30 * 60 * 1000);
  } else if (low.includes('429') || low.includes('503') || low.includes('unavailable') || low.includes('timeout')) {
    cooldowns.set(id, Date.now() + 60 * 1000);
  }
}

const GROQ_FALLBACK_MODELS = ['openai/gpt-oss-120b', 'llama-3.1-8b-instant'];

export function getDirectLlmCandidates(preferred?: string, queryForRouting?: string): ProviderCandidate[] {
  const groqKey = (process.env.GROQ_API_KEY || process.env.GROK_API_KEY || '').trim();
  const nvidiaKey = (process.env.NVIDIA_API_KEY || '').trim();
  const kimiKey = (process.env.KIMI_API_KEY || nvidiaKey || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const openrouterKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  const groqBase = (process.env.GROK_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
  const primaryGroqModel = (process.env.GROK_MODEL || 'openai/gpt-oss-120b').trim();
  const nvidiaBase = (process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
  const nvidiaModel = (process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b').trim();
  const kimiBase = (process.env.KIMI_BASE_URL || nvidiaBase).replace(/\/$/, '');
  const kimiModel = (process.env.KIMI_MODEL || 'moonshotai/kimi-k3.1-pro').trim();

  const route = queryForRouting ? classifyTaskRoute(queryForRouting) : null;
  const groqOrder =
    route?.taskType === 'fast_qa'
      ? ['llama-3.1-8b-instant', primaryGroqModel]
      : [primaryGroqModel, ...GROQ_FALLBACK_MODELS.filter((m) => m !== primaryGroqModel)];

  const groqCandidates: ProviderCandidate[] = groqKey
    ? [...new Set(groqOrder)].map((model) => ({
        id: 'groq' as const,
        apiKey: groqKey,
        model,
        baseUrl: groqBase,
      }))
    : [];

  const all: Record<string, ProviderCandidate[]> = {
    groq: groqCandidates,
    nvidia: nvidiaKey
      ? [{ id: 'nvidia', apiKey: nvidiaKey, model: nvidiaModel, baseUrl: nvidiaBase }]
      : [],
    kimi: kimiKey
      ? [{ id: 'kimi', apiKey: kimiKey, model: kimiModel, baseUrl: kimiBase }]
      : [],
    gemini: geminiKey
      ? [{ id: 'gemini', apiKey: geminiKey, model: 'gemini-3.5-flash-lite' }]
      : [],
    openrouter: openrouterKey
      ? [
          {
            id: 'openrouter',
            apiKey: openrouterKey,
            model: (process.env.OPENROUTER_MODEL || 'openrouter/free').trim(),
            baseUrl: 'https://openrouter.ai/api/v1',
          },
        ]
      : [],
    openai: openaiKey
      ? [{ id: 'openai', apiKey: openaiKey, model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' }]
      : [],
  };

  const choice = (preferred || 'auto').toLowerCase();
  const autoOrder =
    route?.taskType === 'creative'
      ? ['gemini', 'kimi', 'nvidia', 'openai', 'groq', 'openrouter']
      : route?.taskType === 'math_reasoning'
        ? ['kimi', 'nvidia', 'groq', 'gemini', 'openai', 'openrouter']
        : route?.taskType === 'coding' || route?.taskType === 'diagram'
          ? ['nvidia', 'kimi', 'groq', 'openai', 'gemini', 'openrouter']
          : ['groq', 'nvidia', 'kimi', 'gemini', 'openrouter', 'openai'];

  const order =
    choice === 'groq' || choice === 'grok' || choice === 'xai'
      ? ['groq', 'nvidia', 'kimi', 'gemini', 'openrouter', 'openai']
      : choice === 'nvidia'
        ? ['nvidia', 'kimi', 'groq', 'gemini', 'openrouter', 'openai']
        : choice === 'kimi'
          ? ['kimi', 'nvidia', 'groq', 'gemini', 'openrouter', 'openai']
          : choice === 'gemini'
            ? ['gemini', 'nvidia', 'kimi', 'groq', 'openrouter', 'openai']
            : choice === 'openrouter'
              ? ['openrouter', 'nvidia', 'kimi', 'groq', 'gemini', 'openai']
              : choice === 'openai'
                ? ['openai', 'nvidia', 'kimi', 'groq', 'gemini', 'openrouter']
                : autoOrder;

  const configured = order.flatMap((id) => all[id] ?? []);

  if (choice === 'auto' && configured.length > 1) {
    const ready = configured.filter((c) => !isCooledDown(`${c.id}:${c.model}`));
    return ready.length > 0 ? ready : configured;
  }
  return configured;
}

export function hasDirectLlmConfigured(): boolean {
  return getDirectLlmCandidates('auto').length > 0;
}

export function hasDirectProviderConfigured(provider: string | undefined): boolean {
  const choice = (provider || 'auto').toLowerCase();
  if (choice === 'auto') return hasDirectLlmConfigured();
  const normalized = choice === 'grok' || choice === 'xai' ? 'groq' : choice;
  return listDirectLlmProviders().some((p) => p.id === normalized && p.available);
}

export function listDirectLlmProviders(): Array<{
  id: 'groq' | 'nvidia' | 'kimi' | 'gemini' | 'openrouter' | 'openai';
  label: string;
  model: string;
  available: boolean;
}> {
  const groqKey = (process.env.GROQ_API_KEY || process.env.GROK_API_KEY || '').trim();
  const nvidiaKey = (process.env.NVIDIA_API_KEY || '').trim();
  const kimiKey = (process.env.KIMI_API_KEY || nvidiaKey || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const openrouterKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  return [
    {
      id: 'groq',
      label: 'Groq • GPT-OSS 120B',
      model: (process.env.GROK_MODEL || 'openai/gpt-oss-120b').trim(),
      available: Boolean(groqKey),
    },
    {
      id: 'nvidia',
      label: 'NVIDIA • Nemotron 3.5 Super VL 120B',
      model: (process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b').trim(),
      available: Boolean(nvidiaKey),
    },
    {
      id: 'kimi',
      label: 'Moonshot • Kimi K3.1 Pro',
      model: (process.env.KIMI_MODEL || 'moonshotai/kimi-k3.1-pro').trim(),
      available: Boolean(kimiKey),
    },
    {
      id: 'openrouter',
      label: 'OpenRouter • Unified / Free',
      model: (process.env.OPENROUTER_MODEL || 'openrouter/free').trim(),
      available: Boolean(openrouterKey),
    },
    {
      id: 'gemini',
      label: 'Gemini 3.5 Flash Lite',
      model: 'gemini-3.5-flash-lite',
      available: Boolean(geminiKey),
    },
    {
      id: 'openai',
      label: 'OpenAI • GPT-4o Mini',
      model: 'gpt-4o-mini',
      available: Boolean(openaiKey),
    },
  ];
}

function splitDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m?.[1] || !m[2]) return null;
  return { mimeType: m[1], base64: m[2] };
}

async function streamOpenAiCompatible(
  cand: ProviderCandidate,
  history: DirectLlmMessage[],
  latestQuery: string,
  onDelta: (delta: string) => void,
  signal: AbortSignal,
  imageDataUrl?: string,
  voiceMode?: boolean,
): Promise<{ content: string; model: string; inputTokens: number; outputTokens: number; totalTokens: number; firstTokenMs: number }> {
  const started = performance.now();
  const userContent =
    imageDataUrl && cand.id !== 'groq' && cand.id !== 'kimi'
      ? [
          { type: 'text', text: latestQuery },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ]
      : latestQuery;
  const messages = [
    { role: 'system', content: voiceMode ? `${SYSTEM_PROMPT}${VOICE_MODE_ADDENDUM}` : SYSTEM_PROMPT },
    ...history.slice(-12).map((m) => ({
      role: m.role === 'ASSISTANT' ? 'assistant' : 'user',
      content: m.content.slice(0, 2400),
    })),
    { role: 'user', content: userContent },
  ];

  const isGptOss = cand.model.toLowerCase().includes('gpt-oss');
  const isNvidia = cand.id === 'nvidia';
  const isKimi = cand.id === 'kimi';
  const isNimHosted = isNvidia || isKimi;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cand.apiKey}`,
    'Content-Type': 'application/json',
  };
  if (cand.id === 'openrouter') {
    headers['HTTP-Referer'] = process.env.FRONTEND_URL || 'https://nexus-ai-frontend-haen.onrender.com';
    headers['X-Title'] = 'RockAI';
  }

  const body: Record<string, unknown> = {
    model: cand.model,
    messages,
    temperature: voiceMode ? 0.15 : isNimHosted ? 0.6 : 0.3,
    max_tokens: voiceMode ? 512 : 2048,
    stream: true,
  };
  if (!isNimHosted) {
    body.stream_options = { include_usage: true };
  }
  if (isGptOss) {
    body.reasoning_effort = 'low';
  }
  if (isNvidia) {
    // Disable hidden chain-of-thought on Nemotron VL for instant first token (no empty content / timeout)
    body.chat_template_kwargs = { enable_thinking: false };
    body.top_p = 0.95;
  }
  if (isKimi) {
    // Kimi K3.1 Pro uses chat_template_kwargs.thinking=false on NVIDIA NIM
    body.chat_template_kwargs = { thinking: false };
    body.top_p = 0.95;
  }

  const resp = await fetch(`${cand.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(isNimHosted ? 45_000 : 20_000)]),
  });

  if (!resp.ok || !resp.body) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 180)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let firstTokenMs = 0;
  let model = cand.model;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      try {
        const evt = JSON.parse(dataStr) as {
          model?: string;
          choices?: Array<{ delta?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        if (evt.model) model = evt.model;
        const delta = evt.choices?.[0]?.delta?.content;
        if (delta) {
          if (!firstTokenMs) firstTokenMs = Math.round(performance.now() - started);
          content += delta;
          onDelta(delta);
        }
        if (evt.usage) {
          inputTokens = evt.usage.prompt_tokens ?? inputTokens;
          outputTokens = evt.usage.completion_tokens ?? outputTokens;
          totalTokens = evt.usage.total_tokens ?? totalTokens;
        }
      } catch {
        // Ignore partial SSE JSON chunks
      }
    }
  }

  if (!content) throw new Error('Provider returned empty stream.');
  return { content, model, inputTokens, outputTokens, totalTokens, firstTokenMs: firstTokenMs || Math.round(performance.now() - started) };
}

async function streamGeminiDirect(
  cand: ProviderCandidate,
  history: DirectLlmMessage[],
  latestQuery: string,
  onDelta: (delta: string) => void,
  signal: AbortSignal,
  imageDataUrl?: string,
  voiceMode?: boolean,
): Promise<{ content: string; model: string; inputTokens: number; outputTokens: number; totalTokens: number; firstTokenMs: number }> {
  const started = performance.now();
  const imgParts: Array<Record<string, unknown>> = [{ text: latestQuery }];
  if (imageDataUrl) {
    const parsedImg = splitDataUrl(imageDataUrl);
    if (parsedImg) {
      imgParts.push({ inline_data: { mime_type: parsedImg.mimeType, data: parsedImg.base64 } });
    }
  }
  const contents = [
    ...history.slice(-12).map((m) => ({
      role: m.role === 'ASSISTANT' ? 'model' : 'user',
      parts: [{ text: m.content.slice(0, 2400) }],
    })),
    { role: 'user', parts: imgParts },
  ];

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cand.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(cand.apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: voiceMode ? `${SYSTEM_PROMPT}${VOICE_MODE_ADDENDUM}` : SYSTEM_PROMPT }] },
      contents,
      generationConfig: { temperature: voiceMode ? 0.15 : 0.45, maxOutputTokens: voiceMode ? 512 : 4096 },
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
  });

  if (!resp.ok || !resp.body) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 180)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let firstTokenMs = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr) continue;
      try {
        const evt = JSON.parse(dataStr) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
        };
        const text = evt.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
        if (text) {
          if (!firstTokenMs) firstTokenMs = Math.round(performance.now() - started);
          content += text;
          onDelta(text);
        }
        if (evt.usageMetadata) {
          inputTokens = evt.usageMetadata.promptTokenCount ?? inputTokens;
          outputTokens = evt.usageMetadata.candidatesTokenCount ?? outputTokens;
          totalTokens = evt.usageMetadata.totalTokenCount ?? totalTokens;
        }
      } catch {
        // Ignore partial SSE JSON chunks
      }
    }
  }

  if (!content) throw new Error('Gemini returned empty stream.');
  return { content, model: cand.model, inputTokens, outputTokens, totalTokens, firstTokenMs: firstTokenMs || Math.round(performance.now() - started) };
}

export function hasDirectVisionConfigured(): boolean {
  return getDirectLlmCandidates('auto').some((c) => c.id !== 'groq' && c.id !== 'kimi');
}

export async function streamDirectLlm(opts: {
  history: DirectLlmMessage[];
  query: string;
  preferredProvider?: string;
  imageDataUrl?: string;
  voiceMode?: boolean;
  onDelta: (delta: string) => void;
  signal: AbortSignal;
}): Promise<DirectStreamResult> {
  const rawCandidates = getDirectLlmCandidates(opts.preferredProvider, opts.query);
  // Skip text-only Groq/Kimi models when analyzing an attached screenshot
  const candidates = opts.imageDataUrl
    ? rawCandidates.filter((c) => c.id !== 'groq' && c.id !== 'kimi')
    : rawCandidates;
  if (candidates.length === 0) {
    throw new Error(
      opts.imageDataUrl
        ? 'No direct vision LLM key configured on backend.'
        : 'No direct LLM keys configured on backend.',
    );
  }

  const started = performance.now();
  const errors: string[] = [];
  const requestedId = (opts.preferredProvider || 'auto').toLowerCase();

  for (const cand of candidates) {
    let emitted = false;
    const wrappedDelta = (d: string) => {
      emitted = true;
      opts.onDelta(d);
    };
    try {
      const res =
        cand.id === 'gemini'
          ? await streamGeminiDirect(cand, opts.history, opts.query, wrappedDelta, opts.signal, opts.imageDataUrl, opts.voiceMode)
          : await streamOpenAiCompatible(cand, opts.history, opts.query, wrappedDelta, opts.signal, opts.imageDataUrl, opts.voiceMode);
      cooldowns.delete(`${cand.id}:${cand.model}`);
      const fallbackNotice =
        errors.length > 0 && requestedId !== 'auto'
          ? `Fallback from ${requestedId} (${errors[0]?.slice(0, 90)})`
          : undefined;
      return {
        ...res,
        provider: cand.id,
        latencyMs: Math.round(performance.now() - started),
        ...(fallbackNotice ? { fallbackNotice } : {}),
      };
    } catch (err) {
      if (opts.signal.aborted) throw err;
      const msg = err instanceof Error ? err.message : 'unknown error';
      coolDownFor(`${cand.id}:${cand.model}`, msg);
      errors.push(`${cand.id}/${cand.model}: ${msg.slice(0, 100)}`);
      if (emitted) throw err;
    }
  }

  throw new Error(errors.join(' | ') || 'All direct LLM providers failed.');
}

export interface CouncilModelResult {
  id: string;
  roleLabel: string;
  provider: string;
  model: string;
  content: string;
  latencyMs: number;
  totalTokens: number;
  error?: string;
}

export interface CouncilEvaluationScore {
  index: number;
  clarity: number;
  accuracy: number;
  completeness: number;
  total: number;
  note: string;
}

export interface MultiModelCouncilResponse {
  taskRoute: TaskRouteInfo;
  results: CouncilModelResult[];
  evaluation: {
    winnerIndex: number;
    evaluatorModel: string;
    summary: string;
    scores: CouncilEvaluationScore[];
    unifiedAnswer: string;
  };
  totalLatencyMs: number;
}

const COUNCIL_ROLES = [
  {
    label: 'Primary Architect',
    instruction:
      'Focus on delivering the strongest, clearest, best-structured primary solution with concrete steps and crisp Markdown.',
  },
  {
    label: 'Critical Reviewer',
    instruction:
      'Focus on reviewing edge cases, risks, failure modes, security, scalability bottlenecks, and practical optimizations.',
  },
  {
    label: 'Alternative Strategist',
    instruction:
      'Focus on proposing strong alternative approaches, trade-offs, simpler/cheaper options, and real-world recommendations.',
  },
];

async function runSingleCandidate(
  cand: ProviderCandidate,
  history: DirectLlmMessage[],
  prompt: string,
  signal: AbortSignal,
): Promise<{ content: string; model: string; totalTokens: number; latencyMs: number }> {
  const started = performance.now();
  let content = '';
  let totalTokens = 0;
  let model = cand.model;
  const noop = () => undefined;
  const res =
    cand.id === 'gemini'
      ? await streamGeminiDirect(cand, history, prompt, noop, signal)
      : await streamOpenAiCompatible(cand, history, prompt, noop, signal);
  content = res.content;
  totalTokens = res.totalTokens;
  model = res.model;
  return { content, model, totalTokens, latencyMs: Math.round(performance.now() - started) };
}

/**
 * Optional Multi-Model Intelligence Council:
 * Runs 2-3 real distinct configured models in parallel with specialized lenses,
 * then invokes an evaluator pass to score answers, pick the best one, and
 * synthesize one unified answer.
 */
export async function runMultiModelCouncil(opts: {
  history: DirectLlmMessage[];
  query: string;
  maxModels?: number;
  signal: AbortSignal;
}): Promise<MultiModelCouncilResponse> {
  const startedAll = performance.now();
  const taskRoute = classifyTaskRoute(opts.query);
  const allCandidates = getDirectLlmCandidates('auto', opts.query);
  if (allCandidates.length === 0) {
    throw new Error('No direct LLM keys configured on backend for Multi-Model Comparison.');
  }

  const limit = Math.min(3, Math.max(2, opts.maxModels ?? 3));
  // Prefer distinct providers first; then fill remaining slots with distinct model IDs
  const chosen: ProviderCandidate[] = [];
  const seenProviders = new Set<string>();
  const seenModels = new Set<string>();
  for (const c of allCandidates) {
    if (chosen.length >= limit) break;
    if (!seenProviders.has(c.id)) {
      chosen.push(c);
      seenProviders.add(c.id);
      seenModels.add(`${c.id}:${c.model}`);
    }
  }
  for (const c of allCandidates) {
    if (chosen.length >= limit) break;
    const key = `${c.id}:${c.model}`;
    if (!seenModels.has(key)) {
      chosen.push(c);
      seenModels.add(key);
    }
  }

  const settled = await Promise.allSettled(
    chosen.map((cand, idx) => {
      const role = COUNCIL_ROLES[idx] ?? COUNCIL_ROLES[0]!;
      const specializedQuery = `[Role: ${role.label}] ${role.instruction}\n\nUser request:\n${opts.query}`;
      return runSingleCandidate(cand, opts.history, specializedQuery, opts.signal);
    }),
  );

  const results: CouncilModelResult[] = chosen.map((cand, idx) => {
    const role = COUNCIL_ROLES[idx] ?? COUNCIL_ROLES[0]!;
    const outcome = settled[idx]!;
    if (outcome.status === 'fulfilled') {
      return {
        id: crypto.randomUUID(),
        roleLabel: role.label,
        provider: cand.id,
        model: outcome.value.model,
        content: outcome.value.content,
        latencyMs: outcome.value.latencyMs,
        totalTokens: outcome.value.totalTokens,
      };
    }
    const errMsg = outcome.reason instanceof Error ? outcome.reason.message : 'Model failed';
    coolDownFor(`${cand.id}:${cand.model}`, errMsg);
    return {
      id: crypto.randomUUID(),
      roleLabel: role.label,
      provider: cand.id,
      model: cand.model,
      content: '',
      latencyMs: 0,
      totalTokens: 0,
      error: errMsg.slice(0, 140),
    };
  });

  const successful = results
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => r.content.trim().length > 0);

  if (successful.length === 0) {
    throw new Error('All comparison models failed. Please wait a moment and try again.');
  }

  // Fallback scores if evaluator JSON fails or only 1 model succeeded
  const fallbackScores: CouncilEvaluationScore[] = results.map((r, index) => {
    if (!r.content.trim()) {
      return { index, clarity: 0, accuracy: 0, completeness: 0, total: 0, note: 'Failed to respond.' };
    }
    const lenBoost = Math.min(2, Math.floor(r.content.length / 600));
    return {
      index,
      clarity: 7 + (lenBoost > 0 ? 1 : 0),
      accuracy: 8,
      completeness: 7 + lenBoost,
      total: 22 + lenBoost + (lenBoost > 0 ? 1 : 0),
      note: `${r.roleLabel} perspective completed cleanly.`,
    };
  });
  const bestFallback = successful[0]!;

  let winnerIndex = bestFallback.index;
  let evaluatorModel = 'heuristic-fallback';
  let summary = `Compared ${successful.length} model(s). Selected ${bestFallback.r.provider} (${bestFallback.r.model}) as primary winner.`;
  let scores = fallbackScores;
  let unifiedAnswer = bestFallback.r.content;

  if (successful.length >= 2) {
    const evalCand = allCandidates[0]!;
    const evalPrompt = [
      'You are an impartial AI Evaluator & Synthesizer.',
      `User question: "${opts.query}"`,
      '',
      'Evaluate these candidate answers strictly by returning ONLY valid JSON matching this schema (no markdown fences):',
      '{"winnerIndex":0,"summary":"1-2 sentence explanation","scores":[{"index":0,"clarity":8,"accuracy":9,"completeness":8,"total":25,"note":"short note"}],"unifiedAnswer":"One crisp, comprehensive Markdown answer combining the strongest verified points, review warnings, and best alternative trade-offs."}',
      '',
      ...successful.map(
        ({ r, index }) =>
          `--- CANDIDATE index=${index} (${r.roleLabel} | ${r.provider}/${r.model}) ---\n${r.content.slice(0, 2200)}`,
      ),
    ].join('\n');

    try {
      const evalRes = await runSingleCandidate(evalCand, [], evalPrompt, opts.signal);
      evaluatorModel = `${evalCand.id}/${evalRes.model}`;
      const jsonMatch = /\{[\s\S]*\}/.exec(evalRes.content);
      if (jsonMatch?.[0]) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          winnerIndex?: number;
          summary?: string;
          scores?: CouncilEvaluationScore[];
          unifiedAnswer?: string;
        };
        if (
          typeof parsed.winnerIndex === 'number' &&
          results[parsed.winnerIndex]?.content.trim()
        ) {
          winnerIndex = parsed.winnerIndex;
        }
        if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
          summary = parsed.summary.trim();
        }
        if (Array.isArray(parsed.scores) && parsed.scores.length > 0) {
          scores = results.map((_, idx) => {
            const found = parsed.scores?.find((s) => s.index === idx);
            if (!found) return fallbackScores[idx]!;
            const clarity = Math.min(10, Math.max(0, Number(found.clarity) || 0));
            const accuracy = Math.min(10, Math.max(0, Number(found.accuracy) || 0));
            const completeness = Math.min(10, Math.max(0, Number(found.completeness) || 0));
            return {
              index: idx,
              clarity,
              accuracy,
              completeness,
              total: Number(found.total) || clarity + accuracy + completeness,
              note: String(found.note || '').slice(0, 140),
            };
          });
        }
        if (typeof parsed.unifiedAnswer === 'string' && parsed.unifiedAnswer.trim().length > 40) {
          unifiedAnswer = parsed.unifiedAnswer.trim();
        }
      }
    } catch {
      // Keep heuristic fallback cleanly
    }
  }

  return {
    taskRoute,
    results,
    evaluation: {
      winnerIndex,
      evaluatorModel,
      summary,
      scores,
      unifiedAnswer,
    },
    totalLatencyMs: Math.round(performance.now() - startedAll),
  };
}
