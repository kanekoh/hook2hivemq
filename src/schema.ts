import { parseBoolean, parseInteger } from "./utils";

export interface NormalizeEnv {
  TOPIC_DEFAULT?: string;
  QOS_DEFAULT?: string;
  RETAIN_DEFAULT?: string;
}

export interface NormalizedMessage {
  topic: string;
  qos: 0 | 1;
  retain: boolean;
  payload: unknown;
  source?: string;
  type?: string;
  timestamp?: number;
}

export function parseAndNormalize(raw: unknown, env: NormalizeEnv): NormalizedMessage {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("payload must be a JSON object");
  }

  const record = raw as Record<string, unknown>;

  const resolvedTopic = chooseTopic(record.topic, env.TOPIC_DEFAULT);
  if (!resolvedTopic) {
    throw new Error("topic is required");
  }

  const qos = resolveQos(record.qos, env.QOS_DEFAULT);
  const retain = resolveRetain(record.retain, env.RETAIN_DEFAULT);
  const payload = record.payload !== undefined ? record.payload : raw;

  return {
    topic: resolvedTopic,
    qos,
    retain,
    payload,
    source: typeof record.source === "string" ? record.source : undefined,
    type: typeof record.type === "string" ? record.type : undefined,
    timestamp: typeof record.ts === "number" ? record.ts : undefined,
  };
}

function chooseTopic(candidate: unknown, fallback?: string): string | undefined {
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    return candidate.trim();
  }
  if (fallback && fallback.trim().length > 0) {
    return fallback.trim();
  }
  return undefined;
}

function resolveQos(candidate: unknown, fallback?: string): 0 | 1 {
  if (candidate === 1 || candidate === "1") {
    return 1;
  }
  if (candidate === 0 || candidate === "0") {
    return 0;
  }
  const fallbackValue = parseInteger(fallback, 0);
  return fallbackValue === 1 ? 1 : 0;
}

function resolveRetain(candidate: unknown, fallback?: string): boolean {
  if (typeof candidate === "boolean") {
    return candidate;
  }
  if (typeof candidate === "string") {
    return parseBoolean(candidate, parseBoolean(fallback, false));
  }
  return parseBoolean(fallback, false);
}
