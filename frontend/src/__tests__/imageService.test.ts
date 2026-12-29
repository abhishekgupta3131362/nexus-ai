import { describe, expect, it } from 'vitest';
import { detectImagePrompt } from '../services/imageService';

describe('detectImagePrompt', () => {
  it('detects English explicit image generation prompts including prefixed/casual phrasing', () => {
    expect(detectImagePrompt('Generate an image of a futuristic glass office at sunset')).toBe(
      'a futuristic glass office at sunset',
    );
    expect(detectImagePrompt('stop stupid just generate image of mahatma gandhi')).toBe(
      'mahatma gandhi',
    );
    expect(detectImagePrompt('bro give me a photo of mahatma gandhi please')).toBe(
      'mahatma gandhi',
    );
    expect(detectImagePrompt('photo of mahatma gandhi')).toBe('mahatma gandhi');
    expect(detectImagePrompt('portrait of APJ Abdul Kalam')).toBe('portrait of APJ Abdul Kalam');
    expect(detectImagePrompt('create a logo for RockAI')).toBe('logo for RockAI');
    expect(detectImagePrompt('draw a cute orange robot')).toBe('a cute orange robot');
    expect(detectImagePrompt('/img minimalist espresso cup')).toBe('minimalist espresso cup');
  });

  it('detects Hinglish image prompts', () => {
    expect(detectImagePrompt('ek cute puppy ki photo banao')).toBe('ek cute puppy');
    expect(detectImagePrompt('mountain sunset ki image bana do')).toBe('mountain sunset');
    expect(detectImagePrompt('mahatma gandhi ki photo chahiye')).toBe('mahatma gandhi');
    expect(detectImagePrompt('image banao of astronaut on mars')).toBe('astronaut on mars');
  });

  it('avoids false positives on regular chat questions and Mermaid diagrams', () => {
    expect(detectImagePrompt('Explain Newton third law')).toBeNull();
    expect(detectImagePrompt('How do I generate an image in Python?')).toBeNull();
    expect(detectImagePrompt('explain how to create a logo')).toBeNull();
    expect(detectImagePrompt('draw a docker image pipeline')).toBeNull();
    expect(detectImagePrompt('draw conclusions from the uploaded report')).toBeNull();
    expect(detectImagePrompt('create a project plan for Q1')).toBeNull();
    expect(detectImagePrompt('draw a flowchart for JWT login')).toBeNull();
    expect(detectImagePrompt('architecture diagram banao for RockAI')).toBeNull();
    expect(detectImagePrompt('create a sequence diagram for checkout')).toBeNull();
  });
});
