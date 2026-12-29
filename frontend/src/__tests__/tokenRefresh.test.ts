import { describe, expect, it } from 'vitest';
import { isAccessTokenExpiringSoon, readJwtExpMs } from '@/services/apiClient';

function makeFakeJwt(expSeconds: number): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = btoa(JSON.stringify({ sub: 'u1', exp: expSeconds }));
  return `${header}.${payload}.sig`;
}

describe('JWT access token expiry guard', () => {
  it('parses JWT expiry accurately and detects tokens expiring soon', () => {
    const soon = Math.floor(Date.now() / 1000) + 20;
    const later = Math.floor(Date.now() / 1000) + 600;
    const soonJwt = makeFakeJwt(soon);
    const laterJwt = makeFakeJwt(later);

    expect(readJwtExpMs(soonJwt)).toBe(soon * 1000);
    expect(isAccessTokenExpiringSoon(soonJwt, 60)).toBe(true);
    expect(isAccessTokenExpiringSoon(laterJwt, 60)).toBe(false);
    expect(readJwtExpMs('not-a-jwt')).toBeNull();
    expect(isAccessTokenExpiringSoon(null)).toBe(false);
  });
});
