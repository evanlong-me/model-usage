/**
 * Antigravity model ID resolution and placeholder normalization.
 */
import { decodeProtoFields, getLastText, type ProtoField } from './proto';

const PLACEHOLDER_MODEL_MAP: Record<string, string> = {
  model_placeholder_m318: 'gemini-3.8-flash-high',
  model_placeholder_m319: 'gemini-3.8-flash-medium',
  model_placeholder_m320: 'gemini-3.8-flash-low',
  model_placeholder_m298: 'gemini-3.7-flash-high',
  model_placeholder_m299: 'gemini-3.7-flash-medium',
  model_placeholder_m300: 'gemini-3.7-flash-low',
  model_placeholder_m71: 'gemini-3.6-flash-high',
  model_placeholder_m72: 'gemini-3.6-flash-medium',
  model_placeholder_m73: 'gemini-3.6-flash-low',
  model_placeholder_m417: 'gemini-4-argon',
  model_placeholder_m418: 'gemini-4-argon',
  model_placeholder_m419: 'gemini-4-argon',
  model_placeholder_m402: 'claude-opus-5-5',
  model_placeholder_m50: 'gemini-3.1-flash-lite',
  model_placeholder_m26: 'claude-opus-4-6',
  model_placeholder_m35: 'claude-sonnet-4-6',
  model_placeholder_m16: 'gemini-3.1-pro',
  model_placeholder_m36: 'gemini-3.1-pro',
  model_placeholder_m37: 'gemini-3.1-pro',
  model_placeholder_m18: 'gemini-3-flash-preview',
  model_placeholder_m47: 'gemini-3-flash-preview',
  model_placeholder_m84: 'gemini-3-flash-preview',
  model_placeholder_m132: 'gemini-3.5-flash-high',
  model_placeholder_m133: 'gemini-3.5-flash-high',
  model_placeholder_m187: 'gemini-3.5-flash-extra-low',
  model_placeholder_m20: 'gemini-3.5-flash-medium',
  model_openai_gpt_oss_120b_medium: 'gpt-oss-120b-medium',
  'gemini-pro-default': 'gemini-3.1-pro',
  'gemini-pro-agent': 'gemini-3.1-pro',
  'gemini-3-flash-agent': 'gemini-3.5-flash-high',
  'gemini-3-flash-agent-a': 'gemini-3.5-flash-high',
  'gemini-3-flash-agent-b': 'gemini-3.5-flash-high',
  'gemini-3-flash-a': 'gemini-3.5-flash-high',
  'gemini-3-flash-b': 'gemini-3.5-flash-high',
  'gemini-3-flash-c': 'gemini-3-flash-preview',
  'gemini-3-flash': 'gemini-3-flash-preview',
  'gemini-3.5-flash-low': 'gemini-3.5-flash-medium',
  'gemini-3.1-pro-high': 'gemini-3.1-pro',
  'gemini-3.1-pro-low': 'gemini-3.1-pro',
  'gemini-3-pro-high': 'gemini-3-pro',
  'gemini-3-pro-low': 'gemini-3-pro',
  'gemini-neon': 'gemini-4-neon',
  'gemini-carbon': 'gemini-4-carbon',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'gemini-argon': 'gemini-4-argon',
  'gemini-4-helium': 'gemini-helium',
};

const DISPLAY_BASE_MAP: Record<string, string> = {
  'gemini neon': 'gemini-4-neon',
  'gemini 4 neon': 'gemini-4-neon',
  'gemini carbon': 'gemini-4-carbon',
  'gemini 4 carbon': 'gemini-4-carbon',
  'gemini helium': 'gemini-helium',
  'gemini 4 helium': 'gemini-helium',
  'gemini hydrogen': 'gemini-4-hydrogen',
  'gemini 4 hydrogen': 'gemini-4-hydrogen',
  'gemini argon': 'gemini-4-argon',
  'gemini 4 argon': 'gemini-4-argon',
  'gemini 3.8 flash': 'gemini-3.8-flash',
  'gemini 3.8 flash thinking': 'gemini-3.8-flash',
  'gemini 3.7 flash': 'gemini-3.7-flash',
  'gemini 3.7 flash thinking': 'gemini-3.7-flash',
  'gemini 3.7 pro': 'gemini-3.7-pro',
  'gemini 3.7 pro thinking': 'gemini-3.7-pro',
  'gemini 3.6 flash': 'gemini-3.6-flash',
  'gemini 3.6 pro': 'gemini-3.6-pro',
  'gemini 3.5 flash': 'gemini-3.5-flash',
  'gemini 3.1 pro': 'gemini-3.1-pro',
  'gemini 3 flash': 'gemini-3-flash-preview',
  'gemini 3 pro': 'gemini-3-pro',
  'gemini 3 pro thinking': 'gemini-3-pro',
  'gemini 2.5 flash': 'gemini-2.5-flash',
  'gemini 2.5 pro': 'gemini-2.5-pro',
  'gemini 2.0 flash': 'gemini-2.0-flash',
  'gemini 2 flash': 'gemini-2.0-flash',
  'gemini 2.0 pro': 'gemini-2.0-pro',
  'gemini 1.5 flash': 'gemini-1.5-flash',
  'gemini 1.5 pro': 'gemini-1.5-pro',
  'claude 3.7 sonnet': 'claude-3-7-sonnet',
  'claude 3.7 sonnet thinking': 'claude-3-7-sonnet',
  'claude 3.5 sonnet': 'claude-3-5-sonnet',
  'claude 3.5 haiku': 'claude-3-5-haiku',
  'claude 3 opus': 'claude-3-opus',
  'claude sonnet 4.6': 'claude-sonnet-4-6',
  'claude opus 4.6': 'claude-opus-4-6',
  'claude opus 5.5': 'claude-opus-5-5',
  'claude sonnet 5.5': 'claude-sonnet-5-5',
  'claude opus 5.6': 'claude-opus-5-6',
  'claude sonnet 5.6': 'claude-sonnet-5-6',
  'claude haiku 5.5': 'claude-haiku-5-5',
};

const FLASH_EFFORT_FAMILIES = new Set([
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
]);

function modelNameFromNumericId(modelId: number): string {
  switch (modelId) {
    case 246: return 'gemini-2.5-pro';
    case 312: return 'gemini-2.5-flash';
    case 313:
    case 329: return 'gemini-2.5-flash-thinking';
    case 330: return 'gemini-2.5-flash-lite';
    case 281:
    case 282: return 'claude-sonnet-4';
    case 290:
    case 291: return 'claude-opus-4';
    case 333:
    case 334: return 'claude-4.5-sonnet';
    case 340:
    case 341: return 'claude-4.5-haiku';
    case 342: return 'gpt-oss-120b-medium';
    default:
      return modelId >= 1000
        ? `model_placeholder_m${modelId - 1000}`
        : `antigravity-model-${modelId}`;
  }
}

function isUnresolvedPlaceholder(model: string): boolean {
  const lower = model.toLowerCase();
  return lower.startsWith('model_placeholder_m') || lower.startsWith('antigravity-model-');
}

export function normalizeModelName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();

  // Check placeholder / exact alias table first
  if (Object.prototype.hasOwnProperty.call(PLACEHOLDER_MODEL_MAP, lower)) {
    return PLACEHOLDER_MODEL_MAP[lower];
  }

  // Handle Gemini Flash display names with effort suffix like "Gemini 3.8 Flash (High)"
  const parenIdx = lower.indexOf(' (');
  if (parenIdx !== -1 && lower.endsWith(')')) {
    const familyPart = lower.slice(0, parenIdx).trim().replace(/\s+/g, '-');
    const effortPart = lower.slice(parenIdx + 2, -1).trim().replace(/\s+/g, '-');
    if (
      FLASH_EFFORT_FAMILIES.has(familyPart) &&
      (effortPart === 'high' || effortPart === 'medium' || effortPart === 'low' || effortPart === 'extra-low')
    ) {
      return `${familyPart}-${effortPart}`;
    }
  }

  const base = parenIdx !== -1 ? lower.slice(0, parenIdx).trim() : lower.split('(')[0].trim();

  if (Object.prototype.hasOwnProperty.call(PLACEHOLDER_MODEL_MAP, base)) {
    return PLACEHOLDER_MODEL_MAP[base];
  }
  if (Object.prototype.hasOwnProperty.call(DISPLAY_BASE_MAP, base)) {
    return DISPLAY_BASE_MAP[base];
  }

  const converted = base.replace(/\s+/g, '-').replace(/\./g, (m, _offset, str) => {
    // Keep dots in gemini-3.8-flash; convert Claude 4.6 style to 4-6
    return str.startsWith('claude-') ? '-' : m;
  });
  if (
    converted.startsWith('gemini-') ||
    converted.startsWith('claude-') ||
    converted.startsWith('gpt-')
  ) {
    return converted;
  }

  return trimmed;
}

export function extractModelEnum(chatFields: ProtoField[]): string | null {
  for (const f of chatFields) {
    if (f.number !== 20 || f.bytes === undefined) continue;
    const pair = decodeProtoFields(f.bytes);
    const key = getLastText(pair, 1);
    const val = getLastText(pair, 2);
    if (key === 'model_enum' && val) return val;
  }
  return null;
}

export function resolveGenModel(
  displayName: string | null,
  modelEnum: string | null,
  configId: string | null,
  modelId: number | null,
  usageModelId: number | null,
): string | null {
  const fromDisplay = normalizeModelName(displayName);
  if (fromDisplay && !isUnresolvedPlaceholder(fromDisplay)) return fromDisplay;

  const fromEnum = normalizeModelName(modelEnum);
  if (fromEnum && !isUnresolvedPlaceholder(fromEnum)) return fromEnum;

  const fromConfig = normalizeModelName(configId);
  if (fromConfig && !isUnresolvedPlaceholder(fromConfig)) return fromConfig;

  const numericId = modelId ?? usageModelId;
  if (numericId !== null) {
    const fromId = normalizeModelName(modelNameFromNumericId(numericId));
    if (fromId) return fromId;
  }

  return fromDisplay ?? fromEnum ?? fromConfig ?? null;
}
