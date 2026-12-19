const DEFAULT_MAX_ENTRIES = 50_000;
const PRUNE_SIZE_THRESHOLD = 1024;

export type NonceConsumeResult = 'accepted' | 'reused' | 'capacity_exceeded';

export class NonceStore {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  /** key -> expiresAt (ms). Map iteration order doubles as insertion (age) order. */
  private readonly entries = new Map<string, number>();
  private nextPruneAt: number;

  constructor(options: { ttlSec: number; maxEntries?: number; nowProvider?: () => number }) {
    this.ttlMs = options.ttlSec * 1000;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.nowProvider ?? Date.now;
    this.nextPruneAt = this.now() + this.ttlMs;
  }

  consume(deviceId: string, nonce: string): NonceConsumeResult {
    const now = this.now();
    const key = `${deviceId}:${nonce}`;

    const existing = this.entries.get(key);
    if (existing !== undefined && existing > now) return 'reused';

    if (now >= this.nextPruneAt) {
      this.pruneExpired(now);
    }

    // Remove stale key if present before checking capacity.
    if (existing !== undefined) {
      this.entries.delete(key);
    }

    if (this.entries.size >= this.maxEntries) {
      this.pruneExpired(now);
      // Fail-closed: never evict live non-expired nonces to avoid disabling replay protection.
      if (this.entries.size >= this.maxEntries) {
        return 'capacity_exceeded';
      }
    }

    this.entries.set(key, now + this.ttlMs);
    return 'accepted';
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  private pruneExpired(now: number): void {
    // The TTL is constant, so entries expire in insertion order and the scan
    // can stop at the first live one.
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt > now) break;
      this.entries.delete(key);
    }
    this.nextPruneAt =
      now + (this.entries.size > PRUNE_SIZE_THRESHOLD ? Math.min(this.ttlMs, 5_000) : this.ttlMs);
  }
}
