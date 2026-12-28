import { describe, expect, it } from 'vitest';
import { envConfig } from '@/utils/env';

describe('envConfig', () => {
  it('exposes default app name and API base URL', () => {
    expect(envConfig.appName).toBe('NEXUS AI');
    expect(envConfig.apiBaseUrl).toContain('/api/v1');
  });
});
