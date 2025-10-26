const SECRET_LIKE_KEYS = ["password", "secret", "token", "authorization", "signature"];

export type LogLevel = "info" | "warn" | "error" | "debug";

export interface Logger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
}

export function createLogger(requestId: string): Logger {
  const baseMeta = { requestId };

  const log = (level: LogLevel, message: string, meta?: Record<string, unknown>) => {
    const payload = {
      ...baseMeta,
      level,
      message,
      timestamp: new Date().toISOString(),
      ...(meta ? sanitizeMeta(meta) : {}),
    };

    switch (level) {
      case "error":
        console.error(payload);
        break;
      case "warn":
        console.warn(payload);
        break;
      case "debug":
        console.debug(payload);
        break;
      default:
        console.log(payload);
        break;
    }
  };

  return {
    info: (message, meta) => log("info", message, meta),
    warn: (message, meta) => log("warn", message, meta),
    error: (message, meta) => log("error", message, meta),
    debug: (message, meta) => log("debug", message, meta),
  };
}

function sanitizeMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    const lowered = key.toLowerCase();
    if (SECRET_LIKE_KEYS.some((needle) => lowered.includes(needle))) {
      sanitized[key] = "[redacted]";
      continue;
    }
    if (typeof value === "string" && value.length > 256) {
      sanitized[key] = `${value.slice(0, 252)}…`;
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export async function backoff<T>(
  fn: () => Promise<T>,
  { retries, baseMs }: { retries: number; baseMs: number },
): Promise<T> {
  let attempt = 0;
  let lastError: unknown;

  while (attempt <= retries) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === retries) {
        break;
      }
      const delay = baseMs * 2 ** attempt;
      await sleep(delay);
      attempt += 1;
    }
  }

  throw lastError;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class TtlSet {
  private readonly store = new Map<string, number>();

  constructor(private readonly ttlMs: number) {}

  has(key: string): boolean {
    this.sweep();
    const expiry = this.store.get(key);
    if (expiry === undefined) {
      return false;
    }
    if (expiry <= Date.now()) {
      this.store.delete(key);
      return false;
    }
    return true;
  }

  add(key: string): void {
    this.sweep();
    this.store.set(key, Date.now() + this.ttlMs);
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  private sweep(): void {
    if (this.store.size === 0) {
      return;
    }
    const now = Date.now();
    for (const [entryKey, expiry] of this.store) {
      if (expiry <= now) {
        this.store.delete(entryKey);
      }
    }
  }
}

export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; expiresAt: number }>();

  constructor(private readonly limit: number, private readonly windowMs: number) {}

  tryConsume(key: string): boolean {
    const now = Date.now();
    const entry = this.buckets.get(key);
    if (!entry || entry.expiresAt <= now) {
      this.buckets.set(key, { count: 1, expiresAt: now + this.windowMs });
      return true;
    }
    if (entry.count >= this.limit) {
      return false;
    }
    entry.count += 1;
    return true;
  }

  sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.buckets) {
      if (entry.expiresAt <= now) {
        this.buckets.delete(key);
      }
    }
  }
}

export function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return fallback;
}

export function parseInteger(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) {
    return fallback;
  }
  return parsed;
}
