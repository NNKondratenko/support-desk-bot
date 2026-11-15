/**
 * Serializes calls per key (chat) and keeps a minimum gap between them.
 * Messengers limit messages per chat (MAX: 2/s, Telegram: ~1/s in a chat, 20/min in groups);
 * on top of this the adapters honour 429 retry hints.
 */
export class Throttle {
  private readonly gapMs: number;
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly last = new Map<string, number>();

  constructor(gapMs: number) {
    this.gapMs = gapMs;
  }

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const wait = (this.last.get(key) ?? 0) + this.gapMs - Date.now();
        if (wait > 0) await sleep(wait);
        try {
          return await fn();
        } finally {
          this.last.set(key, Date.now());
        }
      });
    this.tails.set(key, next);
    void next.finally(() => {
      if (this.tails.get(key) === next) this.tails.delete(key);
    }).catch(() => {});
    return next;
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Thrown for API errors; `retryAfterSec` is set for rate limiting. The bot token is never included. */
export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterSec: number | null;
  constructor(message: string, status: number, retryAfterSec: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

/** Retries a call that failed with a rate-limit or transient server error. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const e = err as ApiError;
      const retriable = e instanceof ApiError && (e.status === 429 || e.status >= 500);
      if (!retriable || i >= attempts) throw err;
      await sleep(e.retryAfterSec != null ? e.retryAfterSec * 1000 + 250 : 1000 * i);
    }
  }
}
