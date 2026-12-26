const DEFAULT_MAX_ENTRIES = 10_000;

export type AuthFailureCheckResult = { allowed: true } | { allowed: false; retryAfterSec: number };

interface FailureRecord {
  count: number;
  resetAt: number;
}

export class AuthFailureRateLimiter {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  /** Map iteration order doubles as window start (age) order. */
  private readonly records = new Map<string, FailureRecord>();

  constructor(options: {
    maxFailures: number;
    windowMs: number;
    maxEntries?: number;
    nowProvider?: () => number;
  }) {
    this.maxFailures = options.maxFailures;
    this.windowMs = options.windowMs;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.nowProvider ?? Date.now;
  }

  check(key: string): AuthFailureCheckResult {
    const now = this.now();
    const record = this.records.get(key);
    if (record === undefined) return { allowed: true };
    if (record.resetAt <= now) {
      this.records.delete(key);
      return { allowed: true };
    }
    if (record.count >= this.maxFailures) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((record.resetAt - now) / 1000)),
      };
    }
    return { allowed: true };
  }

  recordFailure(key: string): void {
    const now = this.now();
    const record = this.records.get(key);
    if (record !== undefined && record.resetAt > now) {
      if (record.count < this.maxFailures) record.count += 1;
      return;
    }

    // Delete first so a renewed key moves to the end of the iteration order.
    this.records.delete(key);
    if (this.records.size >= this.maxEntries) {
      this.pruneExpired(now);
      if (this.records.size >= this.maxEntries) {
        const oldestKey = this.records.keys().next().value;
        if (oldestKey !== undefined) this.records.delete(oldestKey);
      }
    }
    this.records.set(key, { count: 1, resetAt: now + this.windowMs });
  }

  /** Takes back one failure, for an attempt that was counted before its outcome was known. */
  forgive(key: string): void {
    const record = this.records.get(key);
    if (record === undefined) return;
    record.count -= 1;
    if (record.count <= 0) this.records.delete(key);
  }

  size(): number {
    return this.records.size;
  }

  clear(): void {
    this.records.clear();
  }

  private pruneExpired(now: number): void {
    // The window is constant, so records expire in insertion order.
    for (const [key, record] of this.records) {
      if (record.resetAt > now) break;
      this.records.delete(key);
    }
  }
}
