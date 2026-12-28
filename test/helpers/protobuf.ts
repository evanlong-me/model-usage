/**
 * Minimal protobuf wire encoder for Antigravity test fixtures.
 */

export interface PbUsageInput {
  modelId?: number;
  input?: number;
  output?: number;
  cacheWrite?: number;
  cacheRead?: number;
  thinking?: number;
  response?: number;
  messageId?: string;
  responseId?: string;
  providerMsgId?: string;
}

export interface PbGenMetaInput {
  stepIndices?: number[];
  modelId?: number;
  usage?: Buffer;
  retries?: Buffer[];
  createdAt?: string;
  configId?: string;
  modelEnum?: string;
  displayName?: string;
}

export function encodeVarint(num: number | bigint): Buffer {
  let v = BigInt(num);
  const bytes: number[] = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

export function pbVarint(fieldNum: number, value: number | bigint): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

export function pbBytes(fieldNum: number, buf: Buffer): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

export function pbString(fieldNum: number, str: string): Buffer {
  return pbBytes(fieldNum, Buffer.from(str, 'utf8'));
}

export function pbTimestamp(iso: string): Buffer {
  const ms = Date.parse(iso);
  const sec = Math.floor(ms / 1000);
  const nanos = (ms % 1000) * 1_000_000;
  return Buffer.concat([pbVarint(1, sec), pbVarint(2, nanos)]);
}

export function pbUsage({
  modelId,
  input = 0,
  output = 0,
  cacheWrite = 0,
  cacheRead = 0,
  thinking = 0,
  response = 0,
  messageId,
  responseId,
  providerMsgId,
}: PbUsageInput): Buffer {
  const parts: Buffer[] = [];
  if (modelId) parts.push(pbVarint(1, modelId));
  if (input) parts.push(pbVarint(2, input));
  if (output) parts.push(pbVarint(3, output));
  if (cacheWrite) parts.push(pbVarint(4, cacheWrite));
  if (cacheRead) parts.push(pbVarint(5, cacheRead));
  if (messageId) parts.push(pbString(7, messageId));
  if (thinking) parts.push(pbVarint(9, thinking));
  if (response) parts.push(pbVarint(10, response));
  if (responseId) parts.push(pbString(11, responseId));
  if (providerMsgId) parts.push(pbString(12, providerMsgId));
  return Buffer.concat(parts);
}

export function pbKv(key: string, val: string): Buffer {
  return Buffer.concat([pbString(1, key), pbString(2, val)]);
}

export function pbGenMeta({
  stepIndices = [],
  modelId,
  usage,
  retries = [],
  createdAt,
  configId,
  modelEnum,
  displayName,
}: PbGenMetaInput): Buffer {
  const chatParts: Buffer[] = [];
  if (modelId) chatParts.push(pbVarint(3, modelId));
  if (usage) chatParts.push(pbBytes(4, usage));
  if (createdAt) chatParts.push(pbBytes(9, pbBytes(4, pbTimestamp(createdAt))));
  for (const r of retries) {
    chatParts.push(pbBytes(17, pbBytes(2, r)));
  }
  if (configId) chatParts.push(pbString(19, configId));
  if (modelEnum) chatParts.push(pbBytes(20, pbKv('model_enum', modelEnum)));
  if (displayName) chatParts.push(pbString(21, displayName));

  const rootParts: Buffer[] = [pbBytes(1, Buffer.concat(chatParts))];
  if (stepIndices.length > 0) {
    rootParts.push(pbBytes(2, Buffer.concat(stepIndices.map(encodeVarint))));
  }
  return Buffer.concat(rootParts);
}
