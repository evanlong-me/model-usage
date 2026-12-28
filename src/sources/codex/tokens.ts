/**
 * Codex token counter math, splitting, and payload metadata extraction.
 */
import { safeNumber } from '../common';
import type { TokenCounts } from '../../types';

export interface CodexRawCounters {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  total: number;
}

export function zeroCounters(): CodexRawCounters {
  return { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 };
}

export function parseCounters(obj: Record<string, unknown>): CodexRawCounters {
  return {
    input: safeNumber(obj.input_tokens),
    cached: safeNumber(obj.cached_input_tokens),
    cacheWrite: safeNumber(obj.cache_write_input_tokens),
    output: safeNumber(obj.output_tokens),
    reasoning: safeNumber(obj.reasoning_output_tokens),
    total: safeNumber(obj.total_tokens),
  };
}

export function hasAnyCounter(c: CodexRawCounters): boolean {
  return (
    c.input > 0 ||
    c.cached > 0 ||
    c.cacheWrite > 0 ||
    c.output > 0 ||
    c.reasoning > 0 ||
    c.total > 0
  );
}

export function countersEqual(a: CodexRawCounters, b: CodexRawCounters): boolean {
  return (
    a.input === b.input &&
    a.cached === b.cached &&
    a.cacheWrite === b.cacheWrite &&
    a.output === b.output &&
    a.reasoning === b.reasoning
  );
}

export function splitCodexTokens(delta: CodexRawCounters): TokenCounts {
  const cacheReadTokens = delta.cached;
  const cacheWriteTokens = delta.cacheWrite;

  if (
    delta.input === 0 &&
    cacheReadTokens === 0 &&
    cacheWriteTokens === 0 &&
    delta.output === 0 &&
    delta.reasoning === 0 &&
    delta.total > 0
  ) {
    return {
      inputTokens: delta.total,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    };
  }

  return {
    inputTokens: Math.max(0, delta.input - cacheReadTokens - cacheWriteTokens),
    // OpenAI Responses API output_tokens already includes reasoning_output_tokens
    outputTokens: Math.max(delta.output, delta.reasoning),
    cacheWriteTokens,
    cacheReadTokens,
  };
}

export function extractModelFromPayload(payload: Record<string, unknown> | undefined): string | null {
  if (!payload) return null;
  if (typeof payload.model === 'string' && payload.model.trim()) return payload.model.trim();
  const info = payload.info as Record<string, unknown> | undefined;
  if (info) {
    if (typeof info.model === 'string' && info.model.trim()) return info.model.trim();
    if (typeof info.model_name === 'string' && info.model_name.trim()) return info.model_name.trim();
  }
  return null;
}

export function extractTurnId(
  data: Record<string, unknown>,
  payload: Record<string, unknown> | undefined,
): string | null {
  if (typeof payload?.turn_id === 'string' && payload.turn_id) return payload.turn_id;
  if (typeof data.turn_id === 'string' && data.turn_id) return data.turn_id;
  return null;
}
