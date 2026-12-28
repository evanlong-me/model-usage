/**
 * Minimal zero-dependency Protobuf wire decoder for Antigravity SQLite blobs.
 */

const lossyUtf8Decoder = new TextDecoder('utf-8', { fatal: false });
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export interface ProtoField {
  number: number;
  varint?: bigint;
  bytes?: Uint8Array;
}

function readVarint(buf: Uint8Array, offset: number): { value: bigint; next: number } | null {
  let value = 0n;
  for (let i = 0; i < 10; i++) {
    if (offset + i >= buf.length) return null;
    const byte = buf[offset + i];
    const payload = BigInt(byte & 0x7f);
    if (i === 9 && payload > 1n) return null;
    value |= payload << BigInt(i * 7);
    if ((byte & 0x80) === 0) {
      return { value, next: offset + i + 1 };
    }
  }
  return null;
}

export function decodeUtf8Lossy(buf: Uint8Array): string {
  return lossyUtf8Decoder.decode(buf);
}

export function decodeProtoFields(buf: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let offset = 0;

  while (offset < buf.length) {
    const tagRes = readVarint(buf, offset);
    if (!tagRes) break;
    offset = tagRes.next;

    const fieldNumber = Number(tagRes.value >> 3n);
    const wireType = Number(tagRes.value & 7n);
    if (!Number.isSafeInteger(fieldNumber) || fieldNumber <= 0) break;

    if (wireType === 0) {
      const valRes = readVarint(buf, offset);
      if (!valRes) break;
      offset = valRes.next;
      fields.push({ number: fieldNumber, varint: valRes.value });
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break;
      offset += 8;
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, offset);
      if (!lenRes) break;
      offset = lenRes.next;
      const len = Number(lenRes.value);
      if (!Number.isSafeInteger(len) || len < 0 || offset + len > buf.length) break;
      fields.push({ number: fieldNumber, bytes: buf.subarray(offset, offset + len) });
      offset += len;
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break;
      offset += 4;
    } else {
      break;
    }
  }

  return fields;
}

export function getFirstBytes(fields: ProtoField[], fieldNum: number): Uint8Array | undefined {
  for (const f of fields) {
    if (f.number === fieldNum && f.bytes !== undefined) return f.bytes;
  }
  return undefined;
}

export function getAllBytes(fields: ProtoField[], fieldNum: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const f of fields) {
    if (f.number === fieldNum && f.bytes !== undefined) out.push(f.bytes);
  }
  return out;
}

export function getFirstField(fields: ProtoField[], fieldNum: number): ProtoField | undefined {
  return fields.find((f) => f.number === fieldNum);
}

export function getLastVarint(fields: ProtoField[], fieldNum: number): bigint | undefined {
  for (let i = fields.length - 1; i >= 0; i--) {
    const f = fields[i];
    if (f.number === fieldNum && f.varint !== undefined) return f.varint;
  }
  return undefined;
}

export function getLastText(fields: ProtoField[], fieldNum: number): string | null {
  for (let i = fields.length - 1; i >= 0; i--) {
    const f = fields[i];
    if (f.number === fieldNum && f.bytes !== undefined) {
      try {
        const text = strictUtf8Decoder.decode(f.bytes).trim();
        if (text) return text;
      } catch {
        // ignore non-UTF-8 bytes
      }
    }
  }
  return null;
}

export function decodePackedVarints(fields: ProtoField[], fieldNum: number): number[] {
  const out: number[] = [];
  for (const f of fields) {
    if (f.number !== fieldNum) continue;
    if (f.varint !== undefined) {
      const n = Number(f.varint);
      if (Number.isSafeInteger(n) && n >= 0) out.push(n);
    } else if (f.bytes !== undefined) {
      let offset = 0;
      while (offset < f.bytes.length) {
        const res = readVarint(f.bytes, offset);
        if (!res) break;
        offset = res.next;
        const n = Number(res.value);
        if (Number.isSafeInteger(n) && n >= 0) out.push(n);
      }
    }
  }
  return out;
}

function toIsoFromBigIntMs(ms: bigint): string | null {
  const n = Number(ms);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function decodeProtoTimestamp(field: ProtoField | undefined): string | null {
  if (!field) return null;

  if (field.bytes !== undefined) {
    // Try ISO string first
    try {
      const text = strictUtf8Decoder.decode(field.bytes).trim();
      if (text && /^\d{4}-\d{2}-\d{2}/.test(text)) {
        const ms = Date.parse(text);
        if (!Number.isNaN(ms)) return new Date(ms).toISOString();
      }
    } catch {
      // likely binary google.protobuf.Timestamp
    }

    const tsFields = decodeProtoFields(field.bytes);
    const seconds = getLastVarint(tsFields, 1);
    if (seconds !== undefined && seconds > 0n) {
      const nanos = getLastVarint(tsFields, 2) ?? 0n;
      const clampedNanos = nanos > 999_999_999n ? 999_999_999n : nanos;
      const ms = seconds * 1000n + clampedNanos / 1_000_000n;
      return toIsoFromBigIntMs(ms);
    }
    return null;
  }

  if (field.varint !== undefined && field.varint > 0n) {
    const ms = field.varint < 1_000_000_000_000n ? field.varint * 1000n : field.varint;
    return toIsoFromBigIntMs(ms);
  }

  return null;
}

export function toUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  return null;
}
