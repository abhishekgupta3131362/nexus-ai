import { afterEach, describe, expect, it } from 'vitest';
import {
  getDirectLlmCandidates,
  hasDirectLlmConfigured,
  hasDirectVisionConfigured,
} from '../services/directLlm.service.js';

describe('directLlm fast-path selector', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('orders fast direct providers properly (Groq -> Gemini -> OpenRouter -> OpenAI)', () => {
    process.env.GROQ_API_KEY = 'gsk-test';
    process.env.GEMINI_API_KEY = 'gm-test';
    process.env.OPENROUTER_API_KEY = 'sk-or-test';
    process.env.OPENAI_API_KEY = 'sk-test';

    expect(hasDirectLlmConfigured()).toBe(true);
    expect(getDirectLlmCandidates('auto').map((c) => c.id)).toEqual([
      'groq',
      'groq',
      'gemini',
      'openrouter',
      'openai',
    ]);
    expect(getDirectLlmCandidates('auto').slice(0, 2).map((c) => c.model)).toEqual([
      'openai/gpt-oss-120b',
      'llama-3.1-8b-instant',
    ]);
    expect(getDirectLlmCandidates('openrouter').map((c) => c.id)[0]).toBe('openrouter');
  });

  it('enables both NVIDIA Nemotron VL and Moonshot Kimi K3.1 Pro from NVIDIA_API_KEY', () => {
    delete process.env.GROQ_API_KEY;
    delete process.env.GROK_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.KIMI_API_KEY;
    process.env.NVIDIA_API_KEY = 'nvapi-test';

    const auto = getDirectLlmCandidates('auto');
    expect(auto.map((c) => ({ id: c.id, model: c.model }))).toEqual([
      { id: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
      { id: 'kimi', model: 'moonshotai/kimi-k3.1-pro' },
    ]);
    expect(getDirectLlmCandidates('kimi')[0]?.model).toBe('moonshotai/kimi-k3.1-pro');
    expect(hasDirectVisionConfigured()).toBe(true);
  });

  it('treats standalone KIMI_API_KEY as text-only (no vision claim)', () => {
    delete process.env.GROQ_API_KEY;
    delete process.env.GROK_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENAI_API_KEY;
    process.env.KIMI_API_KEY = 'nvapi-kimi-only';

    expect(getDirectLlmCandidates('auto').map((c) => c.id)).toEqual(['kimi']);
    expect(hasDirectVisionConfigured()).toBe(false);
  });

  it('returns empty array when no backend LLM keys are set', () => {
    delete process.env.GROQ_API_KEY;
    delete process.env.GROK_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.KIMI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENAI_API_KEY;

    expect(hasDirectLlmConfigured()).toBe(false);
    expect(getDirectLlmCandidates('auto')).toEqual([]);
  });
});
