/**
 * Claude Code source adapter.
 *
 * Data:
 *   $CLAUDE_CONFIG_DIRS / $CLAUDE_CONFIG_DIR (each containing projects/ or itself projects/)
 *   $XDG_CONFIG_HOME/claude/projects/<encoded-path>/**\/*.jsonl
 *   ~/.claude/projects/<encoded-path>/**\/*.jsonl
 *
 * Covers flat *.jsonl, sessions/*.jsonl, and nested subagents/ trees.
 * Deduplicates streamed content-block chunks by message.id (+ requestId),
 * handles cache_creation 5m/1h splits safely, and extracts advisor_message iterations.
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
  isDirectory,
  safeCost,
  safeNumber,
} from './common';
import type { Source, Message, UsageResult, ProjectsResult } from '../types';

export const name = 'claude';
const SKIP_DIRS = new Set(['node_modules', '.git']);

// ─── Discovery ───────────────────────────────────────────────────

function toProjectsDir(rawDir: string): string {
  const expanded = expandHomePath(rawDir);
  if (path.basename(expanded) === 'projects') return expanded;
  return path.join(expanded, 'projects');
}

function getProjectsDirs(): string[] {
  const candidates: string[] = [];

  const multi = process.env.CLAUDE_CONFIG_DIRS;
  const single = process.env.CLAUDE_CONFIG_DIR;

  if (multi && multi.trim()) {
    for (const part of multi.split(path.delimiter)) {
      if (part.trim()) candidates.push(toProjectsDir(part));
    }
  } else if (single && single.trim()) {
    for (const part of single.split(',')) {
      if (part.trim()) candidates.push(toProjectsDir(part));
    }
  } else {
    const home = getHomeDir();
    const xdgConfig = process.env.XDG_CONFIG_HOME
      ? expandHomePath(process.env.XDG_CONFIG_HOME)
      : path.join(home, '.config');
    candidates.push(path.join(xdgConfig, 'claude', 'projects'));
    candidates.push(path.join(home, '.claude', 'projects'));
  }

  return dedupePaths(candidates).filter(isDirectory);
}

export function isAvailable(): boolean {
  return getProjectsDirs().length > 0;
}

// ─── Usage extraction & deduplication ────────────────────────────

interface ClaudeCacheCreation {
  ephemeral_5m_input_tokens?: number;
  ephemeral_1h_input_tokens?: number;
}

interface ClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation?: ClaudeCacheCreation | null;
  iterations?: unknown[];
}

function getCacheWriteTokens(usage: ClaudeUsage): number {
  if (usage.cache_creation_input_tokens !== null && usage.cache_creation_input_tokens !== undefined) {
    return safeNumber(usage.cache_creation_input_tokens);
  }
  const split = usage.cache_creation;
  if (split && typeof split === 'object') {
    return (
      safeNumber(split.ephemeral_5m_input_tokens) +
      safeNumber(split.ephemeral_1h_input_tokens)
    );
  }
  return 0;
}

function tokenSum(msg: Message): number {
  return msg.inputTokens + msg.outputTokens + msg.cacheWriteTokens + msg.cacheReadTokens;
}

function shouldReplace(existing: Message, candidate: Message): boolean {
  const existingSum = tokenSum(existing);
  const candidateSum = tokenSum(candidate);
  if (candidateSum > existingSum) return true;
  if (candidateSum === existingSum && candidate.outputTokens >= existing.outputTokens) return true;
  return false;
}

interface PendingMessage {
  key: string | null;
  message: Message;
  hasExplicitProject: boolean;
}

function upsertKeyed(dedupMap: Map<string, Message>, key: string, message: Message): void {
  const existing = dedupMap.get(key);
  if (!existing || shouldReplace(existing, message)) {
    dedupMap.set(key, message);
  }
}

async function scanAllMessages(): Promise<Message[]> {
  const projectsDirs = getProjectsDirs();
  const dedupMap = new Map<string, Message>();
  const unkeyedMessages: Message[] = [];

  for (const projectsDir of projectsDirs) {
    let entries: string[];
    try {
      entries = await fs.readdir(projectsDir);
    } catch (err) {
      console.error(`claude: readdir error (${projectsDir}):`, (err as Error).message);
      continue;
    }

    for (const dir of entries) {
      const dirPath = path.join(projectsDir, dir);
      if (!isDirectory(dirPath)) continue;

      const jsonlFiles = (
        await collectFiles(dirPath, (entry) => entry.endsWith('.jsonl'), { skipDirs: SKIP_DIRS })
      ).sort();

      let dirProjectName: string | null = null;
      const dirPending: PendingMessage[] = [];

      for (const filePath of jsonlFiles) {
        let content: string;
        try {
          content = await fs.readFile(filePath, 'utf8');
        } catch (err) {
          console.error(`claude: read error (${filePath}):`, (err as Error).message);
          continue;
        }

        const lines = content.split('\n');
        let fileProjectName: string | null = null;

        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx].trim();
          if (!line) continue;

          let data: Record<string, unknown>;
          try {
            data = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (!fileProjectName && typeof data.cwd === 'string' && data.cwd.trim()) {
            fileProjectName = cwdToProjectName(data.cwd);
            if (!dirProjectName && fileProjectName) {
              dirProjectName = fileProjectName;
            }
          }

          if (data.type !== 'assistant' && data.type !== 'message') continue;
          const msg = data.message as Record<string, unknown> | undefined;
          if (!msg || !msg.usage || typeof msg.usage !== 'object') continue;

          const model = typeof msg.model === 'string' ? msg.model : null;
          const usage = msg.usage as ClaudeUsage;
          const msgId = typeof msg.id === 'string' && msg.id ? msg.id : null;
          const requestId = typeof data.requestId === 'string' && data.requestId ? data.requestId : null;
          const dedupKey = msgId && requestId ? `${msgId}:${requestId}` : msgId;
          const cost = safeCost(data.costUSD);
          const role = (typeof msg.role === 'string' ? msg.role : null) || 'assistant';
          const timestamp = data.timestamp as string | number | null | undefined;

          if (model !== '<synthetic>') {
            const counts = {
              inputTokens: safeNumber(usage.input_tokens),
              outputTokens: safeNumber(usage.output_tokens),
              cacheWriteTokens: getCacheWriteTokens(usage),
              cacheReadTokens: safeNumber(usage.cache_read_input_tokens),
            };

            if (hasAnyTokens(counts)) {
              dirPending.push({
                key: dedupKey,
                hasExplicitProject: fileProjectName !== null,
                message: createMessage({
                  timestamp,
                  project: fileProjectName,
                  role,
                  inputTokens: counts.inputTokens,
                  outputTokens: counts.outputTokens,
                  cacheWriteTokens: counts.cacheWriteTokens,
                  cacheReadTokens: counts.cacheReadTokens,
                  model,
                  cost,
                }),
              });
            }
          }

          // Advisor iterations represent separate billed API calls
          if (Array.isArray(usage.iterations)) {
            let advisorOrdinal = 0;
            for (const rawIter of usage.iterations) {
              if (!rawIter || typeof rawIter !== 'object') continue;
              const iter = rawIter as ClaudeUsage & { type?: string; model?: string };
              if (iter.type !== 'advisor_message') continue;

              const iterModel = typeof iter.model === 'string' && iter.model ? iter.model : model;
              const ordinal = advisorOrdinal++;
              if (iterModel === '<synthetic>') continue;

              const counts = {
                inputTokens: safeNumber(iter.input_tokens),
                outputTokens: safeNumber(iter.output_tokens),
                cacheWriteTokens: getCacheWriteTokens(iter),
                cacheReadTokens: safeNumber(iter.cache_read_input_tokens),
              };

              if (!hasAnyTokens(counts)) continue;

              const iterKey = dedupKey
                ? `${dedupKey}:advisor:${ordinal}`
                : `${filePath}:${lineIdx}:advisor:${ordinal}`;

              dirPending.push({
                key: iterKey,
                hasExplicitProject: fileProjectName !== null,
                message: createMessage({
                  timestamp,
                  project: fileProjectName,
                  role,
                  inputTokens: counts.inputTokens,
                  outputTokens: counts.outputTokens,
                  cacheWriteTokens: counts.cacheWriteTokens,
                  cacheReadTokens: counts.cacheReadTokens,
                  model: iterModel,
                  cost: 0,
                }),
              });
            }
          }
        }
      }

      // Backfill project name for subagent files lacking cwd, then deduplicate
      for (const pending of dirPending) {
        if (!pending.hasExplicitProject && dirProjectName) {
          pending.message.project = dirProjectName;
        }
        if (pending.key) {
          upsertKeyed(dedupMap, pending.key, pending.message);
        } else {
          unkeyedMessages.push(pending.message);
        }
      }
    }
  }

  const allMessages: Message[] = [];
  for (const m of dedupMap.values()) allMessages.push(m);
  for (const m of unkeyedMessages) allMessages.push(m);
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
