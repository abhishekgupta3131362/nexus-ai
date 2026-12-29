export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export const VOICE_LANGUAGES = [
  { code: 'en-IN', label: 'English (India)' },
  { code: 'hi-IN', label: 'Hindi (भारत)' },
  { code: 'en-US', label: 'English (US)' },
] as const;

export type VoiceLangCode = (typeof VOICE_LANGUAGES)[number]['code'];

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Strips Markdown, diagrams, code fences, URLs, and raw LaTeX so Text-to-Speech
 * reads answers naturally without pronouncing asterisks or backslashes.
 */
export function stripForSpeech(raw: string): string {
  return raw
    .replace(/```mermaid[\s\S]*?```/gi, ' I have included a visual diagram on screen. ')
    .replace(/```[\s\S]*?```/g, ' Code snippet shown on screen. ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\[\d+\]/g, '')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1 over $2')
    .replace(/\\(?:sin|cos|tan|csc|sec|cot|sqrt|theta|pi|alpha|beta|gamma|delta|displaystyle|text|left|right)\b/g, (m) =>
      m.slice(1) === 'displaystyle' || m.slice(1) === 'text' || m.slice(1) === 'left' || m.slice(1) === 'right'
        ? ''
        : ` ${m.slice(1)} `,
    )
    .replace(/\$\$?([^$]+)\$\$?/g, '$1')
    .replace(/[#*_`~>|]+/g, ' ')
    .replace(/^\s*[-+•]\s+/gm, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Splits a streaming text buffer into completed speakable sentences so TTS can
 * begin reading the first sentence while the rest of the answer still streams.
 */
export function extractCompletedSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  const sentences: string[] = [];
  let cursor = 0;

  for (let i = 0; i < buffer.length; i += 1) {
    const ch = buffer[i];
    const next = buffer[i + 1];
    const isEnd = ch === '.' || ch === '?' || ch === '!' || ch === '।';
    if (!isEnd) continue;

    // Avoid splitting decimals like 3.14 or abbreviations like "Mr." / "Dr."
    if (ch === '.' && i > 0 && /\d/.test(buffer[i - 1] ?? '') && /\d/.test(next ?? '')) {
      continue;
    }
    const isBoundary = !next || /\s|\n/.test(next);
    if (!isBoundary) continue;

    const slice = buffer.slice(cursor, i + 1).trim();
    if (slice.length >= 4) {
      sentences.push(slice);
      cursor = i + 1;
    }
  }

  return { sentences, remainder: buffer.slice(cursor) };
}

export interface GroundingBadgeInfo {
  kind: 'grounded' | 'refused' | 'general';
  label: string;
  className: string;
}

export function classifyGroundingBadge(
  evidenceStatus: string | null | undefined,
  citationCount: number,
): GroundingBadgeInfo {
  const status = (evidenceStatus || '').toLowerCase();
  if (citationCount > 0 || status === 'sufficient' || status === 'grounded') {
    return {
      kind: 'grounded',
      label: `Verified from Docs${citationCount > 0 ? ` (${citationCount})` : ''}`,
      className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    };
  }
  if (status === 'no_evidence' || status === 'insufficient' || status === 'refused') {
    return {
      kind: 'refused',
      label: 'No Doc Evidence • Refused to Guess',
      className: 'border-sky-200 bg-sky-50 text-sky-800',
    };
  }
  return {
    kind: 'general',
    label: 'General Knowledge • Verify Critical Facts',
    className: 'border-amber-200 bg-amber-50 text-amber-800',
  };
}
