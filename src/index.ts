import { verifySignature } from "./crypto";
import { NormalizedMessage, parseAndNormalize, type NormalizeEnv } from "./schema";
import {
  FixedWindowRateLimiter,
  TtlSet,
  backoff,
  createLogger,
  parseInteger,
} from "./utils";
import { publish } from "./mqtt";

interface Env extends NormalizeEnv {
  HIVEMQ_WS_URL: string;
  HIVEMQ_USERNAME: string;
  HIVEMQ_PASSWORD: string;
  WEBHOOK_SIGNING_SECRET?: string;
  MQTT_RETRY_MAX?: string;
  MQTT_RETRY_BASE_MS?: string;
}

const rateLimiter = new FixedWindowRateLimiter(60, 60_000);
const idempotencyCache = new TtlSet(5 * 60_000);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const requestId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    const logger = createLogger(requestId);

    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/") {
      return methodNotAllowed();
    }

    const clientIp = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (!rateLimiter.tryConsume(clientIp)) {
      logger.warn("rate limit exceeded", { clientIp });
      return new Response("too many requests", { status: 429 });
    }
    ctx.waitUntil(Promise.resolve().then(() => rateLimiter.sweep()));

    const idemKey = request.headers.get("Idempotency-Key");
    let idempotencyRegistered = false;
    if (idemKey) {
      if (idempotencyCache.has(idemKey)) {
        logger.warn("duplicate idempotency key rejected", { clientIp });
        return new Response("duplicate request", { status: 409 });
      }
      idempotencyCache.add(idemKey);
      idempotencyRegistered = true;
    }

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      cleanupIdempotency(idemKey, idempotencyRegistered);
      return new Response("unsupported media type", { status: 415 });
    }

    let rawBody = "";
    try {
      rawBody = await request.text();
    } catch (error) {
      cleanupIdempotency(idemKey, idempotencyRegistered);
      logger.error("failed to read request body", normalizeError(error));
      return new Response("bad request", { status: 400 });
    }

    let parsedBody: unknown;
    try {
      parsedBody = rawBody.length > 0 ? JSON.parse(rawBody) : {};
    } catch (error) {
      cleanupIdempotency(idemKey, idempotencyRegistered);
      logger.warn("invalid json payload", { bodySize: rawBody.length, ...normalizeError(error) });
      return new Response("invalid json", { status: 400 });
    }

    if (env.WEBHOOK_SIGNING_SECRET) {
      const signatureHeader = request.headers.get("X-Signature");
      const signatureValid = await verifySignature(rawBody, env.WEBHOOK_SIGNING_SECRET, signatureHeader);
      if (!signatureValid) {
        cleanupIdempotency(idemKey, idempotencyRegistered);
        logger.warn("signature verification failed", { hasHeader: Boolean(signatureHeader) });
        return new Response("unauthorized", { status: 401 });
      }
    }

    let normalized: NormalizedMessage;
    try {
      normalized = parseAndNormalize(parsedBody, env);
    } catch (error) {
      cleanupIdempotency(idemKey, idempotencyRegistered);
      logger.warn("payload validation error", normalizeError(error));
      return new Response("bad request", { status: 400 });
    }

    if (!env.HIVEMQ_WS_URL || !env.HIVEMQ_USERNAME || !env.HIVEMQ_PASSWORD) {
      cleanupIdempotency(idemKey, idempotencyRegistered);
      logger.error("missing mqtt configuration");
      return new Response("server misconfiguration", { status: 500 });
    }

    let payloadText: string;
    try {
      const payloadValue = normalized.payload === undefined ? null : normalized.payload;
      payloadText = JSON.stringify(payloadValue) ?? "null";
    } catch (error) {
      cleanupIdempotency(idemKey, idempotencyRegistered);
      logger.warn("failed to encode payload", normalizeError(error));
      return new Response("bad payload", { status: 400 });
    }

    const retries = Math.max(parseInteger(env.MQTT_RETRY_MAX, 3), 0);
    const baseMs = Math.max(parseInteger(env.MQTT_RETRY_BASE_MS, 250), 50);

    try {
      await backoff(
        () =>
          publish({
            url: env.HIVEMQ_WS_URL,
            username: env.HIVEMQ_USERNAME,
            password: env.HIVEMQ_PASSWORD,
            topic: normalized.topic,
            payload: payloadText,
            qos: normalized.qos,
            retain: normalized.retain,
          }),
        {
          retries,
          baseMs,
        },
      );
    } catch (error) {
      cleanupIdempotency(idemKey, idempotencyRegistered);
      logger.error("mqtt publish failed", {
        ...normalizeError(error),
        topic: normalized.topic,
        qos: normalized.qos,
        retain: normalized.retain,
      });
      return new Response("upstream error", { status: 502 });
    }

    if (idemKey) {
      // 成功時のみキーを保持し、再送を抑止
      idempotencyRegistered = true;
    }

    logger.info("mqtt publish accepted", {
      topic: normalized.topic,
      qos: normalized.qos,
      retain: normalized.retain,
      source: normalized.source,
    });
    return new Response("accepted", { status: 202 });
  },
};

function cleanupIdempotency(key: string | null, registered: boolean): void {
  if (key && registered) {
    idempotencyCache.delete(key);
  }
}

function normalizeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return { error: error.message };
  }
  return { error: String(error) };
}

function methodNotAllowed(): Response {
  return new Response("method not allowed", {
    status: 405,
    headers: {
      Allow: "POST",
    },
  });
}
