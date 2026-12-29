import { describe, expect, it } from 'vitest';
import {
  classifyGroundingBadge,
  extractCompletedSentences,
  stripForSpeech,
} from '@/utils/voiceSpeech';

describe('Voice Assistant speech utilities', () => {
  it('strips markdown, mermaid blocks, citations, and latex for natural TTS', () => {
    const raw = '**Newton** proved $F = ma$ [1].\n```mermaid\nflowchart TD\nA-->B\n```\nCheck https://example.com';
    const spoken = stripForSpeech(raw);
    expect(spoken).toContain('Newton proved F = ma');
    expect(spoken).toContain('visual diagram on screen');
    expect(spoken).not.toContain('**');
    expect(spoken).not.toContain('[1]');
    expect(spoken).not.toContain('https://');
  });

  it('splits completed sentences cleanly without breaking decimals', () => {
    const res = extractCompletedSentences('Pi is 3.14 approx. Second sentence? Third pending');
    expect(res.sentences).toEqual(['Pi is 3.14 approx.', 'Second sentence?']);
    expect(res.remainder.trim()).toBe('Third pending');
  });

  it('classifies anti-hallucination grounding badges accurately', () => {
    expect(classifyGroundingBadge('grounded', 2).kind).toBe('grounded');
    expect(classifyGroundingBadge('no_evidence', 0).kind).toBe('refused');
    expect(classifyGroundingBadge('general_fast_path', 0).kind).toBe('general');
  });
});
