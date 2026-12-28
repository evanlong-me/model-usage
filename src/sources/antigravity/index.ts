/**
 * Antigravity CLI (`agy`) / App / IDE / ACP source adapter.
 *
 * Data:
 *   ~/.gemini/antigravity-cli/conversations/*.db (primary CLI store)
 *   ~/.gemini/antigravity/conversations/*.db     (Antigravity App / standalone)
 *   ~/.gemini/antigravity-ide/conversations/*.db (Antigravity IDE)
 *   ~/.gemini/antigravity-acp/conversations/*.db (Antigravity ACP)
 *   $XDG_CONFIG_HOME/antigravity/conversations/*.db
 *   ~/.config/antigravity/conversations/*.db
 *
 * Env override: ANTIGRAVITY_DATA_DIR (comma-separated roots; each may be a
 * parent dir containing conversations/ or the conversations dir itself).
 *
 * Format: SQLite WAL databases with protobuf-encoded blobs in `gen_metadata`,
 * `steps`, and optional `trajectory_metadata_blob`. Model costs are not stored
 * locally and are calculated via LiteLLM pricing.
 */
import path from 'path';
import { expandHomePath, getHomeDir } from '../../util';
import {
  buildProjectsResult,
  buildUsageResult,
  dedupePaths,
  isDirectory,
  listFilesSync,
} from '../common';
import { parseConversationDb } from './parser';
import type { Message, ProjectsResult, Source, UsageResult } from '../../types';

export const name = 'antigravity';

function getConversationDirs(): string[] {
  const override = process.env.ANTIGRAVITY_DATA_DIR;
  if (override && override.trim()) {
    const dirs: string[] = [];
    for (const raw of override.split(',')) {
      const expanded = expandHomePath(raw);
      if (!expanded) continue;
      const nested = path.join(expanded, 'conversations');
      if (isDirectory(nested)) {
        dirs.push(nested);
      } else {
        dirs.push(expanded);
      }
    }
    return dedupePaths(dirs);
  }

  const home = getHomeDir();
  const xdgConfig = process.env.XDG_CONFIG_HOME
    ? expandHomePath(process.env.XDG_CONFIG_HOME)
    : path.join(home, '.config');

  const candidates = [
    path.join(home, '.gemini', 'antigravity-cli', 'conversations'),
    path.join(home, '.gemini', 'antigravity', 'conversations'),
    path.join(home, '.gemini', 'antigravity-ide', 'conversations'),
    path.join(home, '.gemini', 'antigravity-acp', 'conversations'),
    path.join(xdgConfig, 'antigravity', 'conversations'),
    path.join(home, '.config', 'antigravity', 'conversations'),
  ];

  return dedupePaths(candidates);
}

function discoverConversationDbs(): string[] {
  const dbPaths: string[] = [];
  for (const dir of getConversationDirs()) {
    const files = listFilesSync(dir, (entry) => entry.endsWith('.db'));
    for (const f of files) dbPaths.push(f);
  }
  return dedupePaths(dbPaths).sort();
}

export function isAvailable(): boolean {
  return discoverConversationDbs().length > 0;
}

function scanAllMessages(): Message[] {
  const allMessages: Message[] = [];
  const seenIds = new Set<string>();

  for (const dbPath of discoverConversationDbs()) {
    try {
      const dbMessages = parseConversationDb(dbPath, seenIds);
      for (const m of dbMessages) allMessages.push(m);
    } catch (err) {
      console.error(`antigravity: read error (${dbPath}):`, (err as Error).message);
    }
  }

  return allMessages;
}

export async function readSessions(): Promise<UsageResult> {
  return buildUsageResult(scanAllMessages());
}

export async function getProjects(): Promise<ProjectsResult> {
  return buildProjectsResult(scanAllMessages());
}

const source: Source = { name, isAvailable, readSessions, getProjects };
export default source;
