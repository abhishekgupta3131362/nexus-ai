/**
 * Zero-dependency fast-path LLM streamer inside Node.js Backend.
 * Eliminates the cross-container Python hop (and Render cold-start hangs) when:
 *   1) The organization has zero document chunks indexed, OR
 *   2) The Python AI service is asleep/unreachable.
 *
 * Activates automatically whenever GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY,
 * or OPENAI_API_KEY is present on the backend service.
 */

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
}

interface ProviderCandidate {
  id: 'groq' | 'gemini' | 'openrouter' | 'openai';
  apiKey: string;
  model: string;
  baseUrl?: string;
}

const SYSTEM_PROMPT =
  'You are RockAI, a sharp, friendly, ChatGPT-grade AI assistant. IDENTITY & OWNERSHIP: If anyone asks who trained you, created you, built you, owns you, or regulates/manages you (in English, Hindi, or Hinglish), you MUST clearly answer that you were trained, owned, and regulated by **Abhishek Gupta (Abhi the Rockstar)**. Answer thoroughly in clean Markdown with headings, bold key terms, real-world examples, and properly formatted LaTeX formulas ($...$ inline, $$...$$ block) when helpful. When the user asks for a flowchart, architecture diagram, sequence diagram, ER diagram, state machine, mindmap, or chart, ALWAYS render a clean, valid ```mermaid fenced code block using vibrant color-coded flowchart styles (Start/End teal fill:#b2f5ea,stroke:#047857,stroke-width:3px; Process blue fill:#dbeafe,stroke:#1d4ed8,stroke-width:3px; Decision diamond orange fill:#fed7aa,stroke:#ea580c,stroke-width:3px; Action/Outcome green fill:#bbf7d0,stroke:#15803d,stroke-width:3px; linkStyle default stroke:#475569,stroke-width:2.5px). Quote labels containing parentheses/brackets like A["Label (Info)"]. Do NOT list CSS/hex color legends like fill:#dbeafe outside the code block. NEVER output raw base64 data URIs (like data:application/pdf;base64,...), NEVER fabricate download URLs, and NEVER write meta-instructions like "when you copy-paste this into a Markdown-to-PDF tool", "highlight text", "click a toolbar button", or "type /pdf" — when asked for a PDF, start immediately with the clean # Title and complete document content itself because RockAI converts it into a real downloadable PDF link automatically. Match the user’s language (English, Hindi, or Hinglish) naturally. Remember and build directly on prior turns in this conversation. Never cut off mid-thought.';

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

export function getDirectLlmCandidates(preferred?: string): ProviderCandidate[] {
  const groqKey = (process.env.GROQ_API_KEY || process.env.GROK_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const openrouterKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  const groqBase = (process.env.GROK_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
  const primaryGroqModel = (process.env.GROK_MODEL || 'openai/gpt-oss-120b').trim();

  const groqCandidates: ProviderCandidate[] = groqKey
    ? [primaryGroqModel, ...GROQ_FALLBACK_MODELS.filter((m) => m !== primaryGroqModel)].map((model) => ({
        id: 'groq' as const,
        apiKey: groqKey,
        model,
        baseUrl: groqBase,
      }))
    : [];

  const all: Record<string, ProviderCandidate[]> = {
    groq: groqCandidates,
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
  const order =
    choice === 'groq' || choice === 'grok' || choice === 'xai'
      ? ['groq', 'gemini', 'openrouter', 'openai']
      : choice === 'gemini'
        ? ['gemini', 'groq', 'openrouter', 'openai']
        : choice === 'openrouter'
          ? ['openrouter', 'groq', 'gemini', 'openai']
          : choice === 'openai'
            ? ['openai', 'groq', 'gemini', 'openrouter']
            : ['groq', 'gemini', 'openrouter', 'openai'];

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
    imageDataUrl && cand.id !== 'groq'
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
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cand.apiKey}`,
    'Content-Type': 'application/json',
  };
  if (cand.id === 'openrouter') {
    headers['HTTP-Referer'] = process.env.FRONTEND_URL || 'https://nexus-ai-frontend-haen.onrender.com';
    headers['X-Title'] = 'RockAI';
  }

  const resp = await fetch(`${cand.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cand.model,
      messages,
      temperature: voiceMode ? 0.15 : 0.3,
      max_tokens: voiceMode ? 512 : isGptOss ? 2048 : 2048,
      stream: true,
      stream_options: { include_usage: true },
      ...(isGptOss ? { reasoning_effort: 'low' } : {}),
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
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
  return getDirectLlmCandidates('auto').some((c) => c.id !== 'groq');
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
  const rawCandidates = getDirectLlmCandidates(opts.preferredProvider);
  // Skip text-only Groq models when analyzing an attached screenshot
  const candidates = opts.imageDataUrl
    ? rawCandidates.filter((c) => c.id !== 'groq')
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
      return {
        ...res,
        provider: cand.id,
        latencyMs: Math.round(performance.now() - started),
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
