import type { RedisClientType } from 'redis';
import type { Logger } from '../config/logger.js';

const KEY_PREFIX = 'rockai:';
const MAX_MEMORY_KEYS = 512;

export interface CacheClientLike {
  readonly isReady?: boolean;
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string, options?: { EX?: number }) => Promise<unknown>;
  del: (key: string | string[]) => Promise<unknown>;
  incr: (key: string) => Promise<number>;
  expire: (key: string, seconds: number) => Promise<unknown>;
}

/**
 * Redis-backed JSON cache with automatic bounded in-memory TTL fallback.
 * Uses O(1) versioned keys for namespace invalidation (never runs KEYS *).
 */
export class CacheService {
  private readonly mem = new Map<string, { raw: string; expiresAt: number }>();

  constructor(
    private readonly redisClient?: CacheClientLike | RedisClientType | null,
    private readonly logger?: Logger,
  ) {}

  get storeMode(): 'redis' | 'memory' {
    return this.redisClient?.isReady ? 'redis' : 'memory';
  }

  private fullKey(key: string): string {
    return `${KEY_PREFIX}${key}`;
  }

  async getJson<T>(key: string): Promise<{ hit: true; value: T; store: 'redis' | 'memory' } | { hit: false }> {
    const fk = this.fullKey(key);
    if (this.redisClient?.isReady) {
      try {
        const raw = await this.redisClient.get(fk);
        if (raw !== null) {
          return { hit: true, value: JSON.parse(raw) as T, store: 'redis' };
        }
        return { hit: false };
      } catch (err) {
        this.logger?.warn({ key, err: err instanceof Error ? err.message : 'unknown' }, 'Redis cache GET failed');
      }
    }

    const entry = this.mem.get(fk);
    if (!entry) return { hit: false };
    if (Date.now() >= entry.expiresAt) {
      this.mem.delete(fk);
      return { hit: false };
    }
    try {
      return { hit: true, value: JSON.parse(entry.raw) as T, store: 'memory' };
    } catch {
      this.mem.delete(fk);
      return { hit: false };
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0) return;
    const fk = this.fullKey(key);
    const raw = JSON.stringify(value);

    if (this.redisClient?.isReady) {
      try {
        await this.redisClient.set(fk, raw, { EX: Math.floor(ttlSeconds) });
        return;
      } catch (err) {
        this.logger?.warn({ key, err: err instanceof Error ? err.message : 'unknown' }, 'Redis cache SET failed');
      }
    }

    if (this.mem.size >= MAX_MEMORY_KEYS) {
      this.mem.clear();
    }
    this.mem.set(fk, { raw, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const fullKeys = keys.map((k) => this.fullKey(k));
    for (const fk of fullKeys) this.mem.delete(fk);
    if (this.redisClient?.isReady) {
      try {
        await this.redisClient.del(fullKeys);
      } catch (err) {
        this.logger?.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Redis cache DEL failed');
      }
    }
  }

  async getVersion(scope: string): Promise<number> {
    const res = await this.getJson<number>(`ver:${scope}`);
    return res.hit && Number.isFinite(res.value) ? res.value : 1;
  }

  async bumpVersion(scope: string, ttlSeconds = 86_400): Promise<number> {
    const fk = this.fullKey(`ver:${scope}`);
    if (this.redisClient?.isReady) {
      try {
        const next = await this.redisClient.incr(fk);
        await this.redisClient.expire(fk, ttlSeconds);
        return next;
      } catch (err) {
        this.logger?.warn({ scope, err: err instanceof Error ? err.message : 'unknown' }, 'Redis cache INCR failed');
      }
    }
    const next = (await this.getVersion(scope)) + 1;
    await this.setJson(`ver:${scope}`, next, ttlSeconds);
    return next;
  }
}
