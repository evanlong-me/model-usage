/**
 * OpenCode payload decoding and message mapping helpers.
 */
import { cwdToProjectName } from '../../util';
import { createMessage, hasAnyTokens, safeCost, safeNumber } from '../common';
import type { Message } from '../../types';

const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function decodeJsonColumn(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  let text: string;
  if (typeof raw === 'string') {
    text = raw;
  } else if (raw instanceof Uint8Array) {
    text = textDecoder.decode(raw);
  } else {
    return null;
  }
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseModelValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const id =
      (typeof obj.id === 'string' && obj.id.trim()) ||
      (typeof obj.modelID === 'string' && obj.modelID.trim());
    return id || null;
  }
  const text = raw instanceof Uint8Array ? textDecoder.decode(raw) : typeof raw === 'string' ? raw : '';
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === 'string' && parsed.trim()) return parsed.trim();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const id =
        (typeof obj.id === 'string' && obj.id.trim()) ||
        (typeof obj.modelID === 'string' && obj.modelID.trim());
      return id || null;
    }
  } catch {
    // plain model string
    return trimmed;
  }
  return null;
}

export function buildMessageFromPayload(
  data: Record<string, unknown>,
  fallbackDir: string | null | undefined,
  fallbackTimestamp: string | number | null | undefined,
): Message | null {
  const tokens = data.tokens as
    | {
        input?: unknown;
        output?: unknown;
        reasoning?: unknown;
        cache?: { read?: unknown; write?: unknown };
      }
    | undefined;
  if (!tokens || typeof tokens !== 'object') return null;

  const counts = {
    inputTokens: safeNumber(tokens.input),
    outputTokens: safeNumber(tokens.output) + safeNumber(tokens.reasoning),
    cacheReadTokens: safeNumber(tokens.cache?.read),
    cacheWriteTokens: safeNumber(tokens.cache?.write),
  };

  if (!hasAnyTokens(counts)) return null;

  const model =
    (typeof data.modelID === 'string' && data.modelID.trim() ? data.modelID.trim() : null) ??
    parseModelValue(data.model);

  const timeObj =
    data.time && typeof data.time === 'object'
      ? (data.time as { created?: string | number | null })
      : undefined;
  const timestamp = timeObj?.created ?? fallbackTimestamp;

  const pathObj =
    data.path && typeof data.path === 'object'
      ? (data.path as { cwd?: string | null })
      : undefined;
  const cwd = typeof pathObj?.cwd === 'string' && pathObj.cwd.trim() ? pathObj.cwd : fallbackDir;

  return createMessage({
    timestamp,
    project: cwdToProjectName(cwd),
    role: 'assistant',
    inputTokens: counts.inputTokens,
    outputTokens: counts.outputTokens,
    cacheWriteTokens: counts.cacheWriteTokens,
    cacheReadTokens: counts.cacheReadTokens,
    model,
    cost: safeCost(data.cost),
  });
}
