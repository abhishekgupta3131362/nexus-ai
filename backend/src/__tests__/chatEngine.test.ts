import { describe, expect, it } from 'vitest';
import {
  getSharedChatSnapshot,
  saveSharedChatSnapshot,
} from '../routes/conversations.routes.js';
import { classifyTaskRoute } from '../services/directLlm.service.js';

describe('Module 1 AI Chat Engine helpers', () => {
  it('routes tasks intelligently based on prompt intent', () => {
    expect(classifyTaskRoute('Design a scalable AI architecture with microservices').taskType).toBe('coding');
    expect(classifyTaskRoute('Draw a flowchart for checkout process').taskType).toBe('diagram');
    expect(classifyTaskRoute('Prove the Pythagorean theorem with equations').taskType).toBe('math_reasoning');
    expect(classifyTaskRoute('Write a creative LinkedIn post about AI').taskType).toBe('creative');
    expect(classifyTaskRoute('hi there').taskType).toBe('fast_qa');
  });

  it('stores and retrieves read-only shared conversation snapshots safely', () => {
    const saved = saveSharedChatSnapshot('Architecture Council', [
      { role: 'USER', content: 'Design scalable AI backend' },
      { role: 'ASSISTANT', content: 'Use queue + stateless workers.', modelName: 'openai/gpt-oss-120b' },
    ]);
    const loaded = getSharedChatSnapshot(saved.token);
    expect(loaded?.title).toBe('Architecture Council');
    expect(loaded?.messages).toHaveLength(2);
    expect(getSharedChatSnapshot('nonexistent-token')).toBeNull();
  });
});
