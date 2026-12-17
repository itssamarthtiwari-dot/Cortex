import { AppError } from "@/lib/api/errors";

type Entry = { count: number; resetAt: number };

// Per-process fixed-window limiter. Good enough for a single instance and
// zero-dependency local development; swap the store for DB/Redis to scale out.
const globalStore = globalThis as unknown as { __cortexRateLimits?: Map<string, Entry> };

function store(): Map<string, Entry> {
  if (!globalStore.__cortexRateLimits) {
    globalStore.__cortexRateLimits = new Map();
  }
  return globalStore.__cortexRateLimits;
}

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const map = store();
  const now = Date.now();

  if (map.size > 5000) {
    for (const [k, entry] of map) {
      if (entry.resetAt <= now) map.delete(k);
    }
  }

  let entry = map.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    map.set(key, entry);
  }

  if (entry.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  entry.count += 1;
  return { allowed: true, remaining: Math.max(0, limit - entry.count), retryAfterSeconds: 0 };
}

export function enforceRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  message = "Too many requests. Please try again shortly.",
): void {
  const result = rateLimit(key, limit, windowMs);
  if (!result.allowed) {
    throw new AppError(429, "RATE_LIMITED", message, { retryAfterSeconds: result.retryAfterSeconds });
  }
}

/** Best-effort client IP from proxy headers; "unknown" when absent. */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

export function resetRateLimits(): void {
  store().clear();
}
