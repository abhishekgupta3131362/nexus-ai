import { describe, expect, it } from 'vitest';
import { formatFileSize, validateClientFile } from '@/utils/formatters';

describe('document formatters & validation', () => {
  it('formats byte sizes cleanly', () => {
    expect(formatFileSize(500)).toBe('500 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2.00 MB');
  });

  it('accepts allowed non-empty files and rejects invalid or empty files', () => {
    const ok = new File(['hello'], 'policy.pdf', { type: 'application/pdf' });
    expect(validateClientFile(ok)).toBeNull();

    const exe = new File(['mz'], 'run.exe', { type: 'application/octet-stream' });
    expect(validateClientFile(exe)).toContain('Unsupported file type');

    const empty = new File([], 'empty.txt', { type: 'text/plain' });
    expect(validateClientFile(empty)).toContain('empty');
  });
});
