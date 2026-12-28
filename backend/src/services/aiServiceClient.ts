import { getEnv } from '../config/env.js';

export interface AiServiceHealth {
  status: 'up' | 'down';
  latencyMs: number;
}

export async function checkAiServiceHealth(): Promise<AiServiceHealth> {
  const env = getEnv();
  const start = performance.now();
  try {
    const response = await fetch(`${env.AI_SERVICE_URL.replace(/\/$/, '')}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(3000),
    });
    return {
      status: response.ok ? 'up' : 'down',
      latencyMs: Math.round(performance.now() - start),
    };
  } catch {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - start),
    };
  }
}
