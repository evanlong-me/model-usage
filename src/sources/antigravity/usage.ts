/**
 * Antigravity usage parsing, retry mirror detection, and message conversion.
 */
import { createMessage, hasAnyTokens } from '../common';
import {
  decodeProtoFields,
  getAllBytes,
  getFirstBytes,
  getLastText,
  getLastVarint,
  type ProtoField,
} from './proto';
import type { Message } from '../../types';

export interface ModelUsageStats {
  modelId: number | null;
  inputTokens: number;
  totalOutputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  thinkingOutputTokens: number;
  responseOutputTokens: number;
  messageId: string | null;
  responseId: string | null;
  providerAssignedMessageId: string | null;
}

export function parseModelUsage(blob: Uint8Array): ModelUsageStats {
  const fields = decodeProtoFields(blob);
  const rawModelId = getLastVarint(fields, 1);
  const modelId = rawModelId !== undefined && rawModelId > 0n ? Number(rawModelId) : null;
  return {
    modelId,
    inputTokens: Number(getLastVarint(fields, 2) ?? 0n),
    totalOutputTokens: Number(getLastVarint(fields, 3) ?? 0n),
    cacheWriteTokens: Number(getLastVarint(fields, 4) ?? 0n),
    cacheReadTokens: Number(getLastVarint(fields, 5) ?? 0n),
    thinkingOutputTokens: Number(getLastVarint(fields, 9) ?? 0n),
    responseOutputTokens: Number(getLastVarint(fields, 10) ?? 0n),
    messageId: getLastText(fields, 7),
    responseId: getLastText(fields, 11),
    providerAssignedMessageId: getLastText(fields, 12),
  };
}

export function usageIdentityKeys(usage: ModelUsageStats): string[] {
  const keys: string[] = [];
  if (usage.responseId) keys.push(`response:${usage.responseId}`);
  if (usage.providerAssignedMessageId) keys.push(`provider:${usage.providerAssignedMessageId}`);
  if (usage.messageId) keys.push(`message:${usage.messageId}`);
  return keys;
}

function isMirrorOf(retry: ModelUsageStats, primary: ModelUsageStats): boolean {
  if (
    retry.modelId !== primary.modelId ||
    retry.inputTokens !== primary.inputTokens ||
    retry.totalOutputTokens !== primary.totalOutputTokens ||
    retry.cacheWriteTokens !== primary.cacheWriteTokens ||
    retry.cacheReadTokens !== primary.cacheReadTokens ||
    retry.thinkingOutputTokens !== primary.thinkingOutputTokens ||
    retry.responseOutputTokens !== primary.responseOutputTokens
  ) {
    return false;
  }
  const primaryKeys = usageIdentityKeys(primary);
  return usageIdentityKeys(retry).every((k) => primaryKeys.includes(k));
}

export function parseRetryUsages(
  parentFields: ProtoField[],
  fieldNum: number,
  primary: ModelUsageStats | null,
): ModelUsageStats[] {
  const retries: ModelUsageStats[] = [];
  for (const blob of getAllBytes(parentFields, fieldNum)) {
    const retryFields = decodeProtoFields(blob);
    const usageBlob = getFirstBytes(retryFields, 2);
    if (!usageBlob) continue;
    retries.push(parseModelUsage(usageBlob));
  }

  if (primary) {
    const mirrorIdx = retries.findIndex((r) => isMirrorOf(r, primary));
    if (mirrorIdx !== -1) retries.splice(mirrorIdx, 1);
  }

  return retries;
}

function resolvedOutputTokens(usage: ModelUsageStats): number {
  return Math.max(
    usage.totalOutputTokens,
    usage.responseOutputTokens + usage.thinkingOutputTokens,
  );
}

export function isZeroUsage(usage: ModelUsageStats): boolean {
  return !hasAnyTokens({
    inputTokens: usage.inputTokens,
    outputTokens: resolvedOutputTokens(usage),
    cacheWriteTokens: usage.cacheWriteTokens,
    cacheReadTokens: usage.cacheReadTokens,
  });
}

export function tryClaimUsage(usage: ModelUsageStats, seenIds: Set<string>): boolean {
  const keys = usageIdentityKeys(usage);
  for (const k of keys) {
    if (seenIds.has(k)) return false;
  }
  for (const k of keys) {
    seenIds.add(k);
  }
  return true;
}

export function usageToMessage(
  usage: ModelUsageStats,
  timestamp: string | null,
  project: string | null,
  model: string | null,
): Message | null {
  if (isZeroUsage(usage)) return null;
  return createMessage({
    timestamp,
    project,
    role: 'assistant',
    inputTokens: usage.inputTokens,
    outputTokens: resolvedOutputTokens(usage),
    cacheWriteTokens: usage.cacheWriteTokens,
    cacheReadTokens: usage.cacheReadTokens,
    model,
    cost: 0, // calculated via LiteLLM pricing
  });
}
