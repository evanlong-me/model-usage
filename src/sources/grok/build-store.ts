/**
 * Grok Build file-based store readers (`agent-host/sessions/<sid>/usage.json`
 * and `sessions/<encoded-cwd>/<sid>/updates.jsonl`).
 */
import path from 'path';
import fs from 'fs-extra';
import { cwdToProjectName } from '../../util';
import { createMessage } from '../common';
import { expandUsageRows, splitGrokTokens, ticksToUsd, type GrokUsageShape } from './tokens';
import type { Message } from '../../types';

function safeDecodeDirName(encoded: string): string | null {
  try {
    const decoded = decodeURIComponent(encoded);
    return decoded || null;
  } catch {
    return encoded || null;
  }
}

export interface SessionDirEntry {
  sessionId: string;
  sessionDir: string;
  projectName: string | null;
  defaultModel: string | null;
}

export async function discoverSessionDirs(sessionsDir: string): Promise<SessionDirEntry[]> {
  const out: SessionDirEntry[] = [];
  if (!(await fs.pathExists(sessionsDir))) return out;

  let cwdDirs: string[];
  try {
    cwdDirs = await fs.readdir(sessionsDir);
  } catch {
    return out;
  }

  for (const encodedCwd of cwdDirs) {
    const groupDir = path.join(sessionsDir, encodedCwd);
    try {
      if (!(await fs.stat(groupDir)).isDirectory()) continue;
    } catch {
      continue;
    }

    let groupCwd: string | null = null;
    const dotCwdPath = path.join(groupDir, '.cwd');
    try {
      if (await fs.pathExists(dotCwdPath)) {
        const text = (await fs.readFile(dotCwdPath, 'utf8')).trim();
        if (text) groupCwd = text;
      }
    } catch {
      // ignore
    }
    if (!groupCwd) {
      groupCwd = safeDecodeDirName(encodedCwd);
    }

    let sessionNames: string[];
    try {
      sessionNames = await fs.readdir(groupDir);
    } catch {
      continue;
    }

    for (const sessionId of sessionNames) {
      const sDir = path.join(groupDir, sessionId);
      try {
        if (!(await fs.stat(sDir)).isDirectory()) continue;
      } catch {
        continue;
      }

      let projectName = cwdToProjectName(groupCwd);
      let defaultModel: string | null = null;

      const summaryPath = path.join(sDir, 'summary.json');
      try {
        if (await fs.pathExists(summaryPath)) {
          const summary = (await fs.readJson(summaryPath)) as {
            info?: { cwd?: string; id?: string };
            git_root_dir?: string;
            current_model_id?: string;
          };
          const cwd = summary.info?.cwd || summary.git_root_dir;
          if (cwd && cwd.trim()) {
            projectName = cwdToProjectName(cwd);
          }
          if (typeof summary.current_model_id === 'string' && summary.current_model_id.trim()) {
            defaultModel = summary.current_model_id.trim();
          }
        }
      } catch {
        // ignore malformed summary.json
      }

      out.push({ sessionId, sessionDir: sDir, projectName, defaultModel });
    }
  }

  return out;
}

export async function readAgentHostSessions(
  agentHostSessionsDir: string,
  metaBySessionId: Map<string, { projectName: string | null; defaultModel: string | null }>,
  coveredSessionIds: Set<string>,
  seenKeys: Set<string>,
  messages: Message[],
): Promise<void> {
  if (!(await fs.pathExists(agentHostSessionsDir))) return;

  let entries: string[];
  try {
    entries = await fs.readdir(agentHostSessionsDir);
  } catch {
    return;
  }

  for (const sessionId of entries.sort()) {
    const usagePath = path.join(agentHostSessionsDir, sessionId, 'usage.json');
    if (!(await fs.pathExists(usagePath))) continue;

    let parsed: {
      session?: { primaryModelId?: string; cwd?: string };
      turns?: Array<
        GrokUsageShape & {
          turnId?: string;
          endedAt?: string | number;
          primaryModelId?: string;
          usageIsIncomplete?: boolean;
        }
      >;
    };
    try {
      parsed = (await fs.readJson(usagePath)) as typeof parsed;
    } catch {
      continue;
    }

    if (!parsed || !Array.isArray(parsed.turns)) continue;

    const meta = metaBySessionId.get(sessionId);
    const projectName =
      (parsed.session?.cwd ? cwdToProjectName(parsed.session.cwd) : null) ??
      meta?.projectName ??
      null;
    const sessionModel =
      (typeof parsed.session?.primaryModelId === 'string' && parsed.session.primaryModelId.trim()) ||
      meta?.defaultModel ||
      null;

    coveredSessionIds.add(sessionId);

    for (let idx = 0; idx < parsed.turns.length; idx++) {
      const turn = parsed.turns[idx];
      if (!turn || typeof turn !== 'object') continue;
      if (turn.endedAt === undefined || turn.endedAt === null || turn.endedAt === '') continue;

      const endedAtDate = new Date(turn.endedAt);
      if (Number.isNaN(endedAtDate.getTime())) continue;
      const endedAtIso = endedAtDate.toISOString();

      const turnId =
        typeof turn.turnId === 'string' && turn.turnId.trim()
          ? turn.turnId.trim()
          : `turn-${idx + 1}`;
      const turnModel =
        (typeof turn.primaryModelId === 'string' && turn.primaryModelId.trim()) || sessionModel;
      const incomplete = turn.usageIsIncomplete === true;

      for (const row of expandUsageRows(turn, turnModel)) {
        const split = splitGrokTokens(row.usage);
        if (!split.hasUsage) continue;

        const dedupKey = `usage:${turnId}@${endedAtIso}:${row.model || ''}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        const cost = incomplete ? 0 : ticksToUsd(row.usage.costUsdTicks);

        messages.push(
          createMessage({
            timestamp: endedAtIso,
            project: projectName,
            role: 'assistant',
            inputTokens: split.inputTokens,
            outputTokens: split.outputTokens,
            cacheWriteTokens: split.cacheWriteTokens,
            cacheReadTokens: split.cacheReadTokens,
            model: row.model,
            cost,
          }),
        );
      }
    }
  }
}

export async function readBuildSessionDirs(
  sessionEntries: SessionDirEntry[],
  coveredSessionIds: Set<string>,
  seenKeys: Set<string>,
  messages: Message[],
): Promise<void> {
  for (const entry of sessionEntries) {
    if (coveredSessionIds.has(entry.sessionId)) continue;
    const updatesPath = path.join(entry.sessionDir, 'updates.jsonl');
    if (!(await fs.pathExists(updatesPath))) continue;

    let content: string;
    try {
      content = await fs.readFile(updatesPath, 'utf8');
    } catch {
      continue;
    }

    const lines = content.split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      let data: {
        timestamp?: string | number;
        params?: {
          sessionId?: string;
          update?: { sessionUpdate?: string; usage?: GrokUsageShape };
          _meta?: { eventId?: string; agentTimestampMs?: number | string };
        };
      };
      try {
        data = JSON.parse(line) as typeof data;
      } catch {
        continue;
      }

      const update = data.params?.update;
      if (!update || update.sessionUpdate !== 'turn_completed' || !update.usage) continue;

      const meta = data.params?._meta;
      const eventId =
        typeof meta?.eventId === 'string' && meta.eventId.trim() ? meta.eventId.trim() : null;
      const sid =
        (typeof data.params?.sessionId === 'string' && data.params.sessionId.trim()) ||
        entry.sessionId;
      const timestamp = meta?.agentTimestampMs ?? data.timestamp;
      const tsIso = createMessage({ timestamp }).timestamp || '';

      for (const row of expandUsageRows(update.usage, entry.defaultModel)) {
        const split = splitGrokTokens(row.usage);
        if (!split.hasUsage) continue;

        const dedupKey = eventId
          ? `evt:${eventId}:${row.model || ''}`
          : `upd:${sid}|${tsIso}|${row.model || ''}|${split.inputTokens}|${split.outputTokens}|${split.cacheReadTokens}|${split.cacheWriteTokens}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        messages.push(
          createMessage({
            timestamp,
            project: entry.projectName,
            role: 'assistant',
            inputTokens: split.inputTokens,
            outputTokens: split.outputTokens,
            cacheWriteTokens: split.cacheWriteTokens,
            cacheReadTokens: split.cacheReadTokens,
            model: row.model,
            cost: ticksToUsd(row.usage.costUsdTicks),
          }),
        );
      }
    }
  }
}
