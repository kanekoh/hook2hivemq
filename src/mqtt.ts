const encoder = new TextEncoder();

export interface PublishArgs {
  url: string;
  username: string;
  password: string;
  topic: string;
  payload: string;
  qos: 0 | 1;
  retain: boolean;
  keepAlive?: number;
  connectTimeoutMs?: number;
  ackTimeoutMs?: number;
}

export async function publish(args: PublishArgs): Promise<void> {
  const {
    url,
    username,
    password,
    topic,
    payload,
    qos,
    retain,
    keepAlive = 60,
    connectTimeoutMs = 5_000,
    ackTimeoutMs = 5_000,
  } = args;

  if (!url.startsWith("wss://")) {
    throw new Error("mqtt: TLS is required (wss://)");
  }

  const ws = new WebSocket(url, ["mqtt"]);
  ws.binaryType = "arraybuffer";

  try {
    await waitForOpen(ws, connectTimeoutMs);

    const clientId = generateClientId();
    ws.send(
      encodeConnect({
        clientId,
        username,
        password,
        keepAlive,
      }),
    );

    const connAck = await nextPacket(ws, ackTimeoutMs);
    expectConnAck(connAck);

    ws.send(
      encodePublish({
        topic,
        payload,
        qos,
        retain,
      }),
    );

    if (qos === 1) {
      const pubAck = await nextPacket(ws, ackTimeoutMs);
      expectPubAck(pubAck);
    }

    ws.send(encodeDisconnect());
  } finally {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }
}

interface ConnectOptions {
  clientId: string;
  username: string;
  password: string;
  keepAlive: number;
}

function encodeConnect(options: ConnectOptions): Uint8Array {
  const protocolName = encodeString("MQTT");
  const protocolLevel = new Uint8Array([0x04]);
  let connectFlags = 0x02; // Clean Session
  if (options.username) {
    connectFlags |= 0x80;
  }
  if (options.password) {
    connectFlags |= 0x40;
  }

  const keepAlive = encodeUInt16(options.keepAlive);

  const variableHeader = concat(protocolName, protocolLevel, new Uint8Array([connectFlags]), keepAlive);

  const payloadParts: Uint8Array[] = [encodeString(options.clientId)];
  if (options.username) {
    payloadParts.push(encodeString(options.username));
  }
  if (options.password) {
    payloadParts.push(encodeString(options.password));
  }
  const payload = concat(...payloadParts);

  const remainingLength = encodeRemainingLength(variableHeader.length + payload.length);
  const fixedHeader = new Uint8Array([0x10]);

  return concat(fixedHeader, remainingLength, variableHeader, payload);
}

interface PublishOptions {
  topic: string;
  payload: string;
  qos: 0 | 1;
  retain: boolean;
}

function encodePublish(options: PublishOptions): Uint8Array {
  const flags = (options.qos << 1) | (options.retain ? 0x01 : 0x00);
  const fixedHeader = new Uint8Array([0x30 | flags]);
  const topicName = encodeString(options.topic);
  const payloadBytes = encoder.encode(options.payload);

  const variableHeaderParts: Uint8Array[] = [topicName];
  if (options.qos === 1) {
    // 固定のパケットIDを利用（単発 Publish 前提）
    variableHeaderParts.push(encodeUInt16(1));
  }
  const variableHeader = concat(...variableHeaderParts);

  const remainingLength = encodeRemainingLength(variableHeader.length + payloadBytes.length);
  return concat(fixedHeader, remainingLength, variableHeader, new Uint8Array(payloadBytes));
}

function encodeDisconnect(): Uint8Array {
  return new Uint8Array([0xe0, 0x00]);
}

function encodeString(value: string): Uint8Array {
  const data = encoder.encode(value);
  const length = encodeUInt16(data.length);
  return concat(length, new Uint8Array(data));
}

function encodeUInt16(value: number): Uint8Array {
  const buffer = new Uint8Array(2);
  const view = new DataView(buffer.buffer);
  view.setUint16(0, value, false);
  return buffer;
}

function encodeRemainingLength(length: number): Uint8Array {
  const bytes: number[] = [];
  do {
    let digit = length % 128;
    length = Math.floor(length / 128);
    if (length > 0) {
      digit |= 0x80;
    }
    bytes.push(digit);
  } while (length > 0);
  return new Uint8Array(bytes);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, part) => acc + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

async function waitForOpen(ws: WebSocket, timeoutMs: number): Promise<void> {
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      const handleOpen = (): void => {
        cleanup();
        resolve();
      };
      const handleError = (event: Event): void => {
        cleanup();
        reject(new Error(`mqtt: websocket error (${event.type})`));
      };
      const handleClose = (): void => {
        cleanup();
        reject(new Error("mqtt: websocket closed before ready"));
      };

      const cleanup = (): void => {
        ws.removeEventListener("open", handleOpen);
        ws.removeEventListener("error", handleError);
        ws.removeEventListener("close", handleClose);
      };

      ws.addEventListener("open", handleOpen);
      ws.addEventListener("error", handleError);
      ws.addEventListener("close", handleClose);
    }),
    timeoutMs,
    "mqtt: timeout while opening websocket",
  );
}

async function nextPacket(ws: WebSocket, timeoutMs: number): Promise<Uint8Array> {
  return withTimeout(
    new Promise<Uint8Array>((resolve, reject) => {
      const handleMessage = (event: MessageEvent): void => {
        cleanup();
        if (event.data instanceof ArrayBuffer) {
          resolve(new Uint8Array(event.data));
          return;
        }
        if (ArrayBuffer.isView(event.data)) {
          resolve(new Uint8Array(event.data.buffer));
          return;
        }
        reject(new Error("mqtt: unexpected message payload type"));
      };
      const handleError = (event: Event): void => {
        cleanup();
        reject(new Error(`mqtt: websocket error (${event.type})`));
      };
      const handleClose = (): void => {
        cleanup();
        reject(new Error("mqtt: websocket closed unexpectedly"));
      };

      const cleanup = (): void => {
        ws.removeEventListener("message", handleMessage);
        ws.removeEventListener("error", handleError);
        ws.removeEventListener("close", handleClose);
      };

      ws.addEventListener("message", handleMessage);
      ws.addEventListener("error", handleError);
      ws.addEventListener("close", handleClose);
    }),
    timeoutMs,
    "mqtt: timeout while waiting for packet",
  );
}

function expectConnAck(packet: Uint8Array): void {
  if (packet.length < 4 || (packet[0]! & 0xf0) !== 0x20) {
    throw new Error("mqtt: unexpected packet while waiting for CONNACK");
  }
  const returnCode = packet[3]!;
  if (returnCode !== 0x00) {
    throw new Error(`mqtt: broker rejected connection (code ${returnCode})`);
  }
}

function expectPubAck(packet: Uint8Array): void {
  if (packet.length < 4 || (packet[0]! & 0xf0) !== 0x40) {
    throw new Error("mqtt: unexpected packet while waiting for PUBACK");
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(message));
        }, timeoutMs) as unknown as number;
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function generateClientId(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 22);
  }
  const random = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
