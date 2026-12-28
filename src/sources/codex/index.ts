/**
 * Codex CLI source adapter.
 *
 * Data:
 *   $CODEX_HOME/sessions/          (rollouts, *.jsonl and *.jsonl.zst)
 *   $CODEX_HOME/archived_sessions/ (archived rollouts, *.jsonl and *.jsonl.zst)
 *   $CODEX_HOME/history.jsonl      (consolidated history)
 *   (CODEX_HOME defaults to ~/.codex)
 *
 * Supported event patterns:
 *   1. Top-level token_count events (cumulative, delta-tracked from zero)
 *   2. Direct message events with usage
 *   3. event_msg-wrapped token_count events (cumulative, delta-tracked from zero)
 *   4. token_usage_record events (compaction/direct records, reconciled with token_count)
 *
 * Skips external agent replay rollouts (`external-import-turn-*`) and deduplicates
 * forked rollout histories.
 */
import path from 'path';
import zlib from 'node:zlib';
import fs from 'fs-extra';
import { expandHomePath, getHomeDir } from '../../util';
import {
  buildProjectsResult,
  buildUsageResult,
  collectFiles,
  dedupePaths,
} from '../common';
import { processRollout } from './parser';
import type { Message, ProjectsResult, Source, UsageResult } from '../../types';

export const name = 'codex';

function getCodexHome(): string {
  const override = process.env.CODEX_HOME;
  if (override && override.trim()) return expandHomePath(override);
  return path.join(getHomeDir(), '.codex');
}

function getSearchPaths(): { sessionsDirs: string[]; historyFile: string } {
  const codexHome = getCodexHome();
  return {
    sessionsDirs: [
      path.join(codexHome, 'sessions'),
      path.join(codexHome, 'archived_sessions'),
    ],
    historyFile: path.join(codexHome, 'history.jsonl'),
  };
}

export function isAvailable(): boolean {
  const { sessionsDirs, historyFile } = getSearchPaths();
  return sessionsDirs.some((d) => fs.pathExistsSync(d)) || fs.pathExistsSync(historyFile);
}

async function readRolloutContent(filePath: string): Promise<string | null> {
  if (filePath.endsWith('.jsonl.zst')) {
    const zstdFn = (zlib as { zstdDecompressSync?: (buf: Buffer) => Buffer }).zstdDecompressSync;
    if (typeof zstdFn !== 'function') {
      return null;
    }
    const compressed = await fs.readFile(filePath);
    return zstdFn(compressed).toString('utf8');
  }
  return fs.readFile(filePath, 'utf8');
}

async function scanAllMessages(): Promise<Message[]> {
  const { sessionsDirs, historyFile } = getSearchPaths();
  const rolloutFiles: string[] = [];

  for (const dir of sessionsDirs) {
    const found = await collectFiles(
      dir,
      (entry) => entry.endsWith('.jsonl') || entry.endsWith('.jsonl.zst'),
      { onError: (p, err) => console.error(`codex: walk error (${p}):`, err.message) },
    );
    for (const f of found) rolloutFiles.push(f);
  }
  if (await fs.pathExists(historyFile)) {
    rolloutFiles.push(historyFile);
  }

  const files = dedupePaths(rolloutFiles).sort();
  const seenKeys = new Set<string>();
  const allMessages: Message[] = [];

  for (const fp of files) {
    let content: string | null;
    try {
      content = await readRolloutContent(fp);
    } catch (err) {
      console.error(`codex: read error (${fp}):`, (err as Error).message);
      continue;
    }
    if (!content) continue;
    processRollout(fp, content, seenKeys, allMessages);
  }

  return allMessages;
}

export async function readSessions(): Promise<UsageResult> {
  return buildUsageResult(await scanAllMessages());
}

export async function getProjects(): Promise<ProjectsResult> {
  return buildProjectsResult(await scanAllMessages());
}

const source: Source = { name, isAvailable, readSessions, getProjects };
export default source;
