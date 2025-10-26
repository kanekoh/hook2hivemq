const encoder = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

export async function verifySignature(
  body: string,
  secret: string,
  signatureHeader: string | null,
): Promise<boolean> {
  const extracted = extractSignature(signatureHeader);
  if (!secret || !extracted) {
    return false;
  }

  const key = await getKey(secret);
  const macBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  const expected = new Uint8Array(macBuffer);

  const provided = decodeSignature(extracted);
  if (!provided) {
    return false;
  }

  return safeEquals(expected, provided);
}

async function getKey(secret: string): Promise<CryptoKey> {
  const cached = keyCache.get(secret);
  if (cached) {
    return cached;
  }
  const promise = crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );
  keyCache.set(secret, promise);
  return promise;
}

function extractSignature(signatureHeader: string | null): string | null {
  if (!signatureHeader) {
    return null;
  }
  const parts = signatureHeader.split(",");
  for (const part of parts) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex > -1) {
      const label = trimmed.slice(0, eqIndex).toLowerCase();
      if (label.includes("sha256") || label === "sig") {
        return trimmed.slice(eqIndex + 1);
      }
    }
  }
  return signatureHeader.trim();
}

function decodeSignature(value: string): Uint8Array | null {
  if (/^[0-9a-f]+$/i.test(value) && value.length % 2 === 0) {
    return hexToBytes(value);
  }
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
    const binary = atob(padded);
    const buffer = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      buffer[i] = binary.charCodeAt(i);
    }
    return buffer;
  } catch {
    return null;
  }
}

function hexToBytes(value: string): Uint8Array {
  const length = value.length / 2;
  const buffer = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    buffer[i] = Number.parseInt(value.substr(i * 2, 2), 16);
  }
  return buffer;
}

function safeEquals(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}
