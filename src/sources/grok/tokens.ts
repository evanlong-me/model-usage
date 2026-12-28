/**
 * Grok token splitting, tick-to-USD conversion, and modelUsage row expansion.
 */
import { hasAnyTokens, safeNumber } from '../common';

const COST_USD_TICKS_PER_USD = 1e10;

export interface GrokUsageShape {
  inputTokens?: unknown;
  outputTokens?: unknown;
  cachedReadTokens?: unknown;
  cacheCreationTokens?: unknown;
  reasoningTokens?: unknown;
  costUsdTicks?: unknown;
  modelUsage?: Record<string, GrokUsageShape>;
}

export function splitGrokTokens(u: GrokUsageShape): {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  hasUsage: boolean;
} {
  const rawInput = safeNumber(u.inputTokens);
  const rawOutput = safeNumber(u.outputTokens);
  const cacheReadTokens = safeNumber(u.cachedReadTokens);
  const cacheWriteTokens = safeNumber(u.cacheCreationTokens);
  const reasoningTokens = safeNumber(u.reasoningTokens);

  const counts = {
    inputTokens: Math.max(0, rawInput - cacheReadTokens - cacheWriteTokens),
    // reasoningTokens is a subset of outputTokens
    outputTokens: Math.max(rawOutput, reasoningTokens),
    cacheWriteTokens,
    cacheReadTokens,
  };

  return { ...counts, hasUsage: hasAnyTokens(counts) };
}

export function ticksToUsd(ticks: unknown): number {
  if (typeof ticks !== 'number' || !Number.isFinite(ticks) || ticks <= 0) return 0;
  return ticks / COST_USD_TICKS_PER_USD;
}

export function expandUsageRows(
  usage: GrokUsageShape,
  fallbackModel: string | null,
): Array<{ model: string | null; usage: GrokUsageShape }> {
  if (usage.modelUsage && typeof usage.modelUsage === 'object') {
    const entries = Object.entries(usage.modelUsage).filter(
      ([, val]) => val && typeof val === 'object',
    );
    if (entries.length > 0) {
      return entries.map(([model, val]) => ({
        model: model.trim() || fallbackModel,
        usage: val,
      }));
    }
  }
  return [{ model: fallbackModel, usage }];
}
