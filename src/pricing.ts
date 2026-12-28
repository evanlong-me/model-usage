import { createSpinner } from 'nanospinner';
import chalk from 'chalk';
import { fetchJson } from './util';
import type { ModelPricing, PricingMap, TokenCounts } from './types';

export const LITELLM_PRICING_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

let cachedPricing: PricingMap | null = null;
let cacheTimestamp: number | null = null;
const CACHE_DURATION = 60 * 60 * 1000; // 1 hour

function isCacheValid(): boolean {
  return !!(cachedPricing && cacheTimestamp && Date.now() - cacheTimestamp < CACHE_DURATION);
}

/** Fetch model pricing data from LiteLLM. Results are cached in memory for 1 hour. */
export async function fetchModelPricing(useCache = true): Promise<PricingMap> {
  if (useCache && isCacheValid()) {
    return cachedPricing!;
  }

  const spinner = createSpinner('Fetching latest model pricing from LiteLLM...').start();

  try {
    const data = await fetchJson<Record<string, Record<string, unknown>>>(LITELLM_PRICING_URL);
    const pricing: PricingMap = new Map();

    for (const [modelName, modelData] of Object.entries(data)) {
      if (typeof modelData === 'object' && modelData !== null) {
        if (
          modelData.input_cost_per_token !== undefined ||
          modelData.output_cost_per_token !== undefined
        ) {
          pricing.set(modelName, {
            input_cost_per_token: (modelData.input_cost_per_token as number) || 0,
            output_cost_per_token: (modelData.output_cost_per_token as number) || 0,
            cache_creation_input_token_cost:
              (modelData.cache_creation_input_token_cost as number) || 0,
            cache_read_input_token_cost:
              (modelData.cache_read_input_token_cost as number) || 0,
          });
        }
      }
    }

    cachedPricing = pricing;
    cacheTimestamp = Date.now();
    spinner.success({ text: `Loaded pricing for ${pricing.size} models` });
    return pricing;
  } catch (error) {
    spinner.error({ text: `Failed to fetch pricing from LiteLLM: ${(error as Error).message}` });
    console.log(chalk.yellow('⚠️  Cost calculations will show $0.00 until pricing data is available'));

    const emptyMap: PricingMap = new Map();
    cachedPricing = emptyMap;
    cacheTimestamp = Date.now();
    return emptyMap;
  }
}

const PROVIDER_PREFIXES = [
  'anthropic/',
  'openai/',
  'gemini/',
  'google/',
  'vertex_ai/',
  'xai/',
  'x-ai/',
  'deepseek/',
  'claude-3-5-',
  'claude-3-',
  'claude-',
];

const SUFFIX_RE = /-(?:thinking|extra-low|xhigh|high|medium|low|minimal|max)$/;

function buildModelCandidates(rawModel: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | null | undefined): void => {
    if (!value) return;
    if (!seen.has(value)) {
      seen.add(value);
      candidates.push(value);
    }
  };

  const trimmed = rawModel.trim();
  if (!trimmed) return candidates;

  const baseQueue: string[] = [];
  const enqueueBase = (value: string): void => {
    if (!value) return;
    if (!baseQueue.includes(value)) baseQueue.push(value);
  };

  enqueueBase(trimmed);
  enqueueBase(trimmed.toLowerCase());

  // Strip provider prefixes (first `/` and last `/`)
  for (const s of [trimmed, trimmed.toLowerCase()]) {
    const firstSlash = s.indexOf('/');
    if (firstSlash !== -1) enqueueBase(s.slice(firstSlash + 1));
    const lastSlash = s.lastIndexOf('/');
    if (lastSlash !== -1 && lastSlash !== firstSlash) enqueueBase(s.slice(lastSlash + 1));
  }

  // Expand known 2026 suffix / alias variants
  for (let i = 0; i < baseQueue.length; i++) {
    const cur = baseQueue[i];
    const lower = cur.toLowerCase();

    if (lower === 'grok-build') {
      enqueueBase('grok-build-0.1');
    }
    if (lower.endsWith('-build-fast') && lower.startsWith('grok-')) {
      enqueueBase(lower.slice(0, -'-build-fast'.length) + '-fast');
    }
    if (lower.endsWith('-build')) {
      enqueueBase(lower.slice(0, -'-build'.length));
    }
    if (lower === 'gemini-neon') enqueueBase('gemini-4-neon');
    if (lower === 'gemini-carbon') enqueueBase('gemini-4-carbon');
    if (lower === 'gemini-hydrogen') enqueueBase('gemini-4-hydrogen');
    if (lower === 'gemini-argon') enqueueBase('gemini-4-argon');
    if (lower === 'gemini-4-helium') enqueueBase('gemini-helium');
    if (
      lower === 'gemini-4-hydrogen-tiered-high' ||
      lower === 'gemini-4-hydrogen-tiered-xhigh'
    ) {
      enqueueBase('gemini-4-hydrogen');
    }
    if (SUFFIX_RE.test(lower)) {
      enqueueBase(lower.replace(SUFFIX_RE, ''));
    }
    if (lower.endsWith('-preview')) {
      enqueueBase(lower.slice(0, -'-preview'.length));
    } else if (/^gemini-\d+(?:\.\d+)?-pro$/.test(lower)) {
      enqueueBase(`${lower}-preview`);
    }
  }

  for (const base of baseQueue) {
    add(base);
    for (const prefix of PROVIDER_PREFIXES) {
      add(`${prefix}${base}`);
    }
  }

  return candidates;
}

/** Get pricing for a specific model with normalization and safe fuzzy matching. */
export function getModelPricing(
  modelName: string | null,
  pricingData: PricingMap | null,
): ModelPricing | null {
  if (!modelName || !pricingData) return null;

  const exactMatch = pricingData.get(modelName);
  if (exactMatch) return exactMatch;

  const candidates = buildModelCandidates(modelName);
  for (const candidate of candidates) {
    const match = pricingData.get(candidate);
    if (match) return match;
  }

  const lowerCandidates = Array.from(
    new Set(
      candidates
        .filter((c) => !PROVIDER_PREFIXES.some((p) => c.startsWith(p)))
        .map((c) => c.toLowerCase()),
    ),
  );

  // Pass 1: exact case-insensitive match or provider-prefixed suffix match
  for (const candidate of lowerCandidates) {
    for (const [key, value] of pricingData) {
      const lowerKey = key.toLowerCase();
      if (lowerKey === candidate || lowerKey.endsWith(`/${candidate}`)) {
        return value;
      }
    }
  }

  // Pass 2: key contains candidate (prefer shortest matching key)
  let bestInclude: { len: number; value: ModelPricing } | null = null;
  for (const candidate of lowerCandidates) {
    if (candidate.length < 4) continue;
    for (const [key, value] of pricingData) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.includes(candidate)) {
        if (!bestInclude || lowerKey.length < bestInclude.len) {
          bestInclude = { len: lowerKey.length, value };
        }
      }
    }
    if (bestInclude) return bestInclude.value;
  }

  // Pass 3: candidate contains key only when key is reasonably specific (len >= 6), prefer longest
  let bestReverse: { len: number; value: ModelPricing } | null = null;
  for (const candidate of lowerCandidates) {
    for (const [key, value] of pricingData) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.length >= 6 && candidate.includes(lowerKey)) {
        if (!bestReverse || lowerKey.length > bestReverse.len) {
          bestReverse = { len: lowerKey.length, value };
        }
      }
    }
    if (bestReverse) return bestReverse.value;
  }

  return null;
}

/** Calculate cost from token counts and pricing. */
export function calculateCost(tokens: TokenCounts, pricing: ModelPricing | null): number {
  if (!pricing) return 0;

  let cost = 0;
  if (tokens.inputTokens && pricing.input_cost_per_token) {
    cost += tokens.inputTokens * pricing.input_cost_per_token;
  }
  if (tokens.outputTokens && pricing.output_cost_per_token) {
    cost += tokens.outputTokens * pricing.output_cost_per_token;
  }
  if (tokens.cacheWriteTokens && pricing.cache_creation_input_token_cost) {
    cost += tokens.cacheWriteTokens * pricing.cache_creation_input_token_cost;
  }
  if (tokens.cacheReadTokens && pricing.cache_read_input_token_cost) {
    cost += tokens.cacheReadTokens * pricing.cache_read_input_token_cost;
  }
  return cost;
}

/** Get sorted list of all available model names. */
export function getAvailableModels(pricingData: PricingMap | null): string[] {
  if (!pricingData) return [];
  return Array.from(pricingData.keys()).sort();
}
