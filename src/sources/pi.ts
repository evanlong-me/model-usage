/**
 * pi (Earendil) source adapter.
 *
 * Data:
 *   $PI_CODING_AGENT_DIR/sessions/**\/*.jsonl (defaults to ~/.pi/agent/sessions/)
 *   $PI_CODING_AGENT_SESSION_DIR/*.jsonl (optional flat custom session dir)
 *   <agentDir>/settings.json -> sessionDir (optional flat custom session dir)
 *
 * Supported entries:
 *   - type: "session" -> cwd, timestamp, parentSession (for fork dedup)
 *   - type: "message" with message.role === "assistant" and message.usage
 *   - type: "usage" with kind === "cache_warm" (Pi 1.8.0+ cache warming)
 *
 * pi pre-computes costs in usage.cost.total when non-zero; otherwise LiteLLM pricing applies.
 * Note: usage.reasoning is a subset of usage.output in pi-ai, so it is not added on top.
 */
import path from 'path';
import fs from 'fs-extra';
import { cwdToProjectName, expandHomePath, getHomeDir } from '../util';
import {
  buildProjectsResult,
  buildUsageResult,
  collectFiles,
  createMessage,
  dedupePaths,
  hasAnyTokens,
  safeCost,
  safeNumber,
} from './common';
import type { Source, Message, UsageResult, ProjectsResult } from '../types';

export const name = 'pi';

// ─── Discovery ───────────────────────────────────────────────────

function getAgentDir(): string {
  const override = process.env.PI_CODING_AGENT_DIR;
  if (override && override.trim()) return expandHomePath(override);
  return path.join(getHomeDir(), '.pi', 'agent');
}

function getCustomSessionDir(agentDir: string): string | null {
  const envDir = process.env.PI_CODING_AGENT_SESSION_DIR;
  if (envDir && envDir.trim()) {
    const expanded = expandHomePath(envDir);
    if (path.isAbsolute(expanded)) return path.resolve(expanded);
  }

  const settingsPath = path.join(agentDir, 'settings.json');
  try {
    if (fs.pathExistsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '');
      const settings = JSON.parse(raw) as { sessionDir?: unknown };
      if (typeof settings.sessionDir === 'string' && settings.sessionDir.trim()) {
        const expanded = expandHomePath(settings.sessionDir);
        if (path.isAbsolute(expanded)) return path.resolve(expanded);
      }
    }
  } catch {
    // ignore malformed settings.json
  }
  return null;
}

function hasJsonlFileSync(dirPath: string): boolean {
  if (!fs.pathExistsSync(dirPath)) return false;
  let entries: string[];
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return false;
  }
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && entry.endsWith('.jsonl')) return true;
      if (stat.isDirectory() && hasJsonlFileSync(fullPath)) return true;
    } catch {
      // skip
    }
  }
  return false;
}

async function discoverSessionFiles(): Promise<string[]> {
  const agentDir = getAgentDir();
  const files = await collectFiles(path.join(agentDir, 'sessions'), (e) => e.endsWith('.jsonl'));
  const customDir = getCustomSessionDir(agentDir);
  if (customDir) {
    const customFiles = await collectFiles(customDir, (e) => e.endsWith('.jsonl'));
    for (const f of customFiles) files.push(f);
  }
  return dedupePaths(files).sort();
}

export function isAvailable(): boolean {
  const agentDir = getAgentDir();
  if (fs.pathExistsSync(path.join(agentDir, 'sessions'))) return true;
  const customDir = getCustomSessionDir(agentDir);
  return customDir ? hasJsonlFileSync(customDir) : false;
}

// ─── Session parsing & fork deduplication ────────────────────────

interface SessionHeader {
  cwd: string | null;
  timestamp: string | null;
  parentSession: string | null;
}

interface ParsedFile {
  filePath: string;
  header: SessionHeader;
  lines: Record<string, unknown>[];
}

function parseSessionFile(filePath: string, content: string): ParsedFile {
  const rawLines = content.split('\n');
  const lines: Record<string, unknown>[] = [];
  const header: SessionHeader = { cwd: null, timestamp: null, parentSession: null };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (data.type === 'session' && !header.timestamp && !header.cwd && !header.parentSession) {
      if (typeof data.cwd === 'string' && data.cwd.trim()) header.cwd = data.cwd.trim();
      if (typeof data.timestamp === 'string' && data.timestamp.trim()) header.timestamp = data.timestamp.trim();
      if (typeof data.parentSession === 'string' && data.parentSession.trim()) {
        header.parentSession = data.parentSession.trim();
      }
    }
    lines.push(data);
  }

  return { filePath, header, lines };
}

interface PiUsage {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  cost?: { total?: unknown };
}

async function scanAllMessages(): Promise<Message[]> {
  const files = await discoverSessionFiles();
  const parsedFiles: ParsedFile[] = [];

  for (const filePath of files) {
    try {
      const content = await fs.readFile(filePath, 'utf8');
      parsedFiles.push(parseSessionFile(filePath, content));
    } catch (err) {
      console.error(`pi: read error (${filePath}):`, (err as Error).message);
    }
  }

  // Process non-fork sessions FIRST, then forks ordered by header timestamp ascending
  parsedFiles.sort((a, b) => {
    const aFork = a.header.parentSession ? 1 : 0;
    const bFork = b.header.parentSession ? 1 : 0;
    if (aFork !== bFork) return aFork - bFork;
    const aTs = a.header.timestamp ? Date.parse(a.header.timestamp) : 0;
    const bTs = b.header.timestamp ? Date.parse(b.header.timestamp) : 0;
    if (aTs !== bTs) return aTs - bTs;
    return a.filePath.localeCompare(b.filePath);
  });

  const seenEntryKeys = new Set<string>();
  const allMessages: Message[] = [];

  for (const pf of parsedFiles) {
    let projectName = cwdToProjectName(pf.header.cwd);
    let sessionTimestamp: string | null = pf.header.timestamp;

    for (const data of pf.lines) {
      if (data.type === 'session') {
        if (typeof data.cwd === 'string' && data.cwd.trim()) {
          projectName = cwdToProjectName(data.cwd.trim());
        }
        if (typeof data.timestamp === 'string' && data.timestamp.trim()) {
          sessionTimestamp = data.timestamp.trim();
        }
        continue;
      }

      if (data.type === 'message') {
        const msg = data.message as Record<string, unknown> | undefined;
        if (!msg || msg.role !== 'assistant' || !msg.usage || typeof msg.usage !== 'object') {
          continue;
        }

        const usage = msg.usage as PiUsage;
        const counts = {
          inputTokens: safeNumber(usage.input),
          outputTokens: safeNumber(usage.output),
          cacheWriteTokens: safeNumber(usage.cacheWrite),
          cacheReadTokens: safeNumber(usage.cacheRead),
        };
        if (!hasAnyTokens(counts)) continue;

        const rawTs = (data.timestamp as string | number | undefined) ?? sessionTimestamp;
        const message = createMessage({
          timestamp: rawTs,
          project: projectName,
          role: 'assistant',
          inputTokens: counts.inputTokens,
          outputTokens: counts.outputTokens,
          cacheWriteTokens: counts.cacheWriteTokens,
          cacheReadTokens: counts.cacheReadTokens,
          model: typeof msg.model === 'string' ? msg.model : null,
          cost: safeCost(usage.cost?.total),
        });

        const tsKey = message.timestamp || '';
        const responseId = typeof msg.responseId === 'string' && msg.responseId.trim() ? msg.responseId.trim() : null;
        const entryId = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : null;
        const dedupKey = responseId
          ? `resp:${responseId}|${tsKey}`
          : entryId
            ? `id:${entryId}|${tsKey}`
            : null;

        if (dedupKey) {
          if (seenEntryKeys.has(dedupKey)) continue;
          seenEntryKeys.add(dedupKey);
        }

        allMessages.push(message);
        continue;
      }

      // Pi 1.8.0+ cache warming entries
      if (data.type === 'usage' && data.kind === 'cache_warm' && data.usage && typeof data.usage === 'object') {
        const usage = data.usage as PiUsage;
        const counts = {
          inputTokens: safeNumber(usage.input),
          outputTokens: safeNumber(usage.output),
          cacheWriteTokens: safeNumber(usage.cacheWrite),
          cacheReadTokens: safeNumber(usage.cacheRead),
        };
        if (!hasAnyTokens(counts)) continue;

        const rawTs = (data.timestamp as string | number | undefined) ?? sessionTimestamp;
        const message = createMessage({
          timestamp: rawTs,
          project: projectName,
          role: 'assistant',
          inputTokens: counts.inputTokens,
          outputTokens: counts.outputTokens,
          cacheWriteTokens: counts.cacheWriteTokens,
          cacheReadTokens: counts.cacheReadTokens,
          model: typeof data.model === 'string' ? data.model : null,
          cost: safeCost(usage.cost?.total),
        });

        const tsKey = message.timestamp || '';
        const entryId = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : null;
        const dedupKey = entryId ? `usage:${entryId}|${tsKey}` : null;
        if (dedupKey) {
          if (seenEntryKeys.has(dedupKey)) continue;
          seenEntryKeys.add(dedupKey);
        }

        allMessages.push(message);
      }
    }
  }

  return allMessages;
}

// ─── Source API ──────────────────────────────────────────────────

export async function readSessions(): Promise<UsageResult> {
  return buildUsageResult(await scanAllMessages());
}

export async function getProjects(): Promise<ProjectsResult> {
  return buildProjectsResult(await scanAllMessages());
}

const source: Source = { name, isAvailable, readSessions, getProjects };
export default source;
