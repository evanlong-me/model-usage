/**
 * Codex JSONL rollout parser with delta tracking, restart handling,
 * fork deduplication, and token_usage_record reconciliation.
 */
import { cwdToProjectName } from '../../util';
import { createMessage, hasAnyTokens, safeNumber } from '../common';
import {
  countersEqual,
  extractModelFromPayload,
  extractTurnId,
  hasAnyCounter,
  parseCounters,
  splitCodexTokens,
  zeroCounters,
  type CodexRawCounters,
} from './tokens';
import type { Message } from '../../types';

interface PendingCandidate {
  dedupKey: string | null;
  message: Message;
}

interface PendingUsageRecord {
  responseId: string;
  counters: CodexRawCounters;
  threadTotals: CodexRawCounters | null;
  message: Message;
}

export function processRollout(
  filePath: string,
  content: string,
  seenKeys: Set<string>,
  outMessages: Message[],
): void {
  const lines = content.split('\n');
  let sawSessionMeta = false;
  let projectName: string | null = null;
  let sessionId: string | null = null;
  let forkedFromId: string | null = null;
  let currentModel: string | null = null;

  let prevTotals = zeroCounters();
  let restartEpoch = 0;

  let sawExternalImportTurn = false;
  let sawNativeTurn = false;

  const candidates: PendingCandidate[] = [];
  const emittedResponseIds = new Set<string>();
  const pendingUsageRecords = new Map<string, PendingUsageRecord>();
  let latestUsageResponseId: string | null = null;

  const handleTokenCount = (
    info: Record<string, unknown> | undefined,
    payload: Record<string, unknown> | undefined,
    timestamp: string | number | null | undefined,
  ): void => {
    if (!info) return;

    const totalRaw = info.total_token_usage as Record<string, unknown> | undefined;
    const lastRaw = info.last_token_usage as Record<string, unknown> | undefined;

    const infoModel = extractModelFromPayload(payload) ?? extractModelFromPayload({ info });
    if (infoModel) currentModel = infoModel;

    let delta: CodexRawCounters | null = null;
    let dedupKey: string | null = null;
    let curTotalObj: CodexRawCounters | null = null;

    if (totalRaw && typeof totalRaw === 'object') {
      const cur = parseCounters(totalRaw);
      curTotalObj = cur;

      // Detect counter restart (>= 10x drop)
      if (
        (prevTotals.total > 0 && cur.total > 0 && cur.total * 10 <= prevTotals.total) ||
        (prevTotals.input > 0 && cur.input > 0 && cur.input * 10 <= prevTotals.input)
      ) {
        restartEpoch++;
        prevTotals = zeroCounters();
      }

      const d: CodexRawCounters = {
        input: Math.max(0, cur.input - prevTotals.input),
        cached: Math.max(0, cur.cached - prevTotals.cached),
        cacheWrite: Math.max(0, cur.cacheWrite - prevTotals.cacheWrite),
        output: Math.max(0, cur.output - prevTotals.output),
        reasoning: Math.max(0, cur.reasoning - prevTotals.reasoning),
        total: Math.max(0, cur.total - prevTotals.total),
      };

      // Always advance running totals even when delta is 0 (deduplicates repeated emissions)
      prevTotals = {
        input: totalRaw.input_tokens !== undefined ? cur.input : prevTotals.input,
        cached: totalRaw.cached_input_tokens !== undefined ? cur.cached : prevTotals.cached,
        cacheWrite: totalRaw.cache_write_input_tokens !== undefined ? cur.cacheWrite : prevTotals.cacheWrite,
        output: totalRaw.output_tokens !== undefined ? cur.output : prevTotals.output,
        reasoning: totalRaw.reasoning_output_tokens !== undefined ? cur.reasoning : prevTotals.reasoning,
        total: totalRaw.total_tokens !== undefined ? cur.total : prevTotals.total,
      };

      if (!hasAnyCounter(d)) return;
      delta = d;

      const keyThread = forkedFromId || sessionId || filePath;
      dedupKey = `${keyThread}:${cur.total}:${cur.input}:${cur.cached}:${cur.cacheWrite}:${cur.output}:${cur.reasoning}:${restartEpoch}`;
    } else if (lastRaw && typeof lastRaw === 'object') {
      const last = parseCounters(lastRaw);
      if (!hasAnyCounter(last)) return;
      delta = last;
    }

    if (!delta) return;

    // Reconcile pending token_usage_record if this token_count captures it
    if (latestUsageResponseId && pendingUsageRecords.has(latestUsageResponseId)) {
      const pending = pendingUsageRecords.get(latestUsageResponseId)!;
      const matchesDelta = countersEqual(pending.counters, delta);
      const matchesThreadTotal =
        curTotalObj !== null &&
        pending.threadTotals !== null &&
        countersEqual(pending.threadTotals, curTotalObj);
      if (matchesDelta || matchesThreadTotal) {
        pendingUsageRecords.delete(latestUsageResponseId);
        emittedResponseIds.add(latestUsageResponseId);
        latestUsageResponseId = null;
      }
    }

    const split = splitCodexTokens(delta);
    if (!hasAnyTokens(split)) return;

    candidates.push({
      dedupKey,
      message: createMessage({
        timestamp,
        project: projectName,
        role: 'assistant',
        inputTokens: split.inputTokens,
        outputTokens: split.outputTokens,
        cacheWriteTokens: split.cacheWriteTokens,
        cacheReadTokens: split.cacheReadTokens,
        model: currentModel,
      }),
    });
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const payload =
      data.payload && typeof data.payload === 'object'
        ? (data.payload as Record<string, unknown>)
        : undefined;

    // Track external import vs native turns
    const turnId = extractTurnId(data, payload);
    if (turnId) {
      if (turnId.startsWith('external-import-turn-')) {
        sawExternalImportTurn = true;
      } else {
        sawNativeTurn = true;
      }
    }

    // Legacy top-level cwd
    if (!projectName && typeof data.cwd === 'string' && data.cwd.trim()) {
      projectName = cwdToProjectName(data.cwd);
    }

    // First session_meta only (ignore forked child's copied parent session_meta)
    if (data.type === 'session_meta' && payload && !sawSessionMeta) {
      sawSessionMeta = true;
      if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
        projectName = cwdToProjectName(payload.cwd);
      }
      if (typeof payload.id === 'string' && payload.id.trim()) {
        sessionId = payload.id.trim();
      }
      if (typeof payload.forked_from_id === 'string' && payload.forked_from_id.trim()) {
        forkedFromId = payload.forked_from_id.trim();
      }
      const baseInstructions = payload.base_instructions;
      if (baseInstructions && typeof baseInstructions === 'object') {
        const provenance = (baseInstructions as Record<string, unknown>).provenance;
        if (provenance && typeof provenance === 'object') {
          const provModel = (provenance as Record<string, unknown>).model;
          if (!currentModel && typeof provModel === 'string' && provModel.trim()) {
            currentModel = provModel.trim();
          }
        }
      }
      continue;
    }

    // turn_context overrides provenance model and fills missing cwd
    if (data.type === 'turn_context' && payload) {
      if (!projectName && typeof payload.cwd === 'string' && payload.cwd.trim()) {
        projectName = cwdToProjectName(payload.cwd);
      }
      const ctxModel = extractModelFromPayload(payload);
      if (ctxModel) currentModel = ctxModel;
      continue;
    }

    // Legacy message.model
    const msgObj =
      data.message && typeof data.message === 'object'
        ? (data.message as Record<string, unknown>)
        : undefined;
    if (msgObj && typeof msgObj.model === 'string' && msgObj.model.trim()) {
      currentModel = msgObj.model.trim();
    }

    // Pattern 1: top-level token_count
    if (data.type === 'token_count' && data.info && typeof data.info === 'object') {
      handleTokenCount(
        data.info as Record<string, unknown>,
        undefined,
        data.timestamp as string | number | null | undefined,
      );
      continue;
    }

    // Pattern 2: direct message events with usage
    if (msgObj && msgObj.usage && typeof msgObj.usage === 'object') {
      const usage = msgObj.usage as Record<string, unknown>;
      const tokens = {
        inputTokens: safeNumber(usage.input_tokens),
        outputTokens: safeNumber(usage.output_tokens),
        cacheWriteTokens: safeNumber(usage.cache_creation_input_tokens),
        cacheReadTokens: safeNumber(usage.cache_read_input_tokens),
      };

      if (hasAnyTokens(tokens)) {
        candidates.push({
          dedupKey: null,
          message: createMessage({
            timestamp: data.timestamp as string | number | null | undefined,
            project: projectName,
            role: (typeof msgObj.role === 'string' ? msgObj.role : null) || 'assistant',
            inputTokens: tokens.inputTokens,
            outputTokens: tokens.outputTokens,
            cacheWriteTokens: tokens.cacheWriteTokens,
            cacheReadTokens: tokens.cacheReadTokens,
            model: (typeof msgObj.model === 'string' ? msgObj.model : null) || currentModel,
          }),
        });
      }
      continue;
    }

    // Pattern 3: event_msg-wrapped token_count
    if (data.type === 'event_msg' && payload && payload.type === 'token_count') {
      handleTokenCount(
        payload.info as Record<string, unknown> | undefined,
        payload,
        data.timestamp as string | number | null | undefined,
      );
      continue;
    }

    // Pattern 4: token_usage_record (e.g. compaction/direct usage records)
    if (data.type === 'token_usage_record' && payload) {
      const responseId =
        typeof payload.response_id === 'string' && payload.response_id.trim()
          ? payload.response_id.trim()
          : null;
      const usageObj =
        payload.usage && typeof payload.usage === 'object'
          ? (payload.usage as Record<string, unknown>)
          : null;
      if (!responseId || !usageObj || emittedResponseIds.has(responseId)) continue;

      const counters = parseCounters(usageObj);
      if (!hasAnyCounter(counters)) continue;

      const threadTotalObj =
        payload.thread_token_usage && typeof payload.thread_token_usage === 'object'
          ? parseCounters(payload.thread_token_usage as Record<string, unknown>)
          : null;

      const recModel = extractModelFromPayload(payload) || currentModel;
      const split = splitCodexTokens(counters);
      if (!hasAnyTokens(split)) continue;

      if (!pendingUsageRecords.has(responseId)) {
        pendingUsageRecords.set(responseId, {
          responseId,
          counters,
          threadTotals: threadTotalObj,
          message: createMessage({
            timestamp: data.timestamp as string | number | null | undefined,
            project: projectName,
            role: 'assistant',
            inputTokens: split.inputTokens,
            outputTokens: split.outputTokens,
            cacheWriteTokens: split.cacheWriteTokens,
            cacheReadTokens: split.cacheReadTokens,
            model: recModel,
          }),
        });
      }
      latestUsageResponseId = responseId;
    }
  }

  // Skip imported external agent replays (e.g. Claude Code sessions replayed in Codex Desktop)
  if (sawExternalImportTurn && !sawNativeTurn) {
    return;
  }

  // Backfill projectName onto any messages emitted before cwd was seen
  const resolvedProject = projectName || 'unknown';
  for (const c of candidates) {
    if (c.dedupKey) {
      if (seenKeys.has(c.dedupKey)) continue;
      seenKeys.add(c.dedupKey);
    }
    if (c.message.project === 'unknown' && projectName) {
      c.message.project = resolvedProject;
    }
    outMessages.push(c.message);
  }

  // Emit any unreconciled token_usage_record entries (e.g. remote compaction)
  for (const pending of pendingUsageRecords.values()) {
    const key = `resp:${pending.responseId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (pending.message.project === 'unknown' && projectName) {
      pending.message.project = resolvedProject;
    }
    outMessages.push(pending.message);
  }
}
