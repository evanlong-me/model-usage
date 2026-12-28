/**
 * OpenCode source adapter.
 *
 * Data:
 *   $OPENCODE_DATA_DIR (exact directory)
 *   or $XDG_DATA_HOME/opencode/
 *   or ~/.local/share/opencode/
 *
 * SQLite DBs: <OPENCODE_DB_PREFIX || 'opencode'>*.db
 * Supports:
 *   - OpenCode 2.x SQLite (`session_v2` + `session_message`, assistant + compaction)
 *   - OpenCode 1.x SQLite (`session` + `message`)
 *   - Mixed upgraded DBs (reads 1.x `message` first, unions unseen 2.x `session_message`)
 *   - Legacy session-aggregate columns (`session.tokens_input` / `tokens_output`)
 *   - Legacy JSON storage tree (`storage/session/...` + `storage/message/...`)
 */
import path from 'path';
import { expandHomePath, getHomeDir } from '../../util';
import {
  buildProjectsResult,
  buildUsageResult,
  dedupePaths,
  listFilesSync,
} from '../common';
import { readSqliteDb } from './sqlite-store';
import { hasLegacyStorage, readLegacyStorage } from './legacy-store';
import type { Message, ProjectsResult, Source, UsageResult } from '../../types';

export const name = 'opencode';

function getDataDir(): string {
  const override = process.env.OPENCODE_DATA_DIR;
  if (override && override.trim()) return expandHomePath(override);
  const xdgData = process.env.XDG_DATA_HOME;
  const base =
    xdgData && xdgData.trim()
      ? expandHomePath(xdgData)
      : path.join(getHomeDir(), '.local', 'share');
  return path.join(base, 'opencode');
}

function getDbPrefix(): string {
  return process.env.OPENCODE_DB_PREFIX || 'opencode';
}

function discoverDbPaths(dataDir: string): string[] {
  const prefix = getDbPrefix();
  const paths = listFilesSync(dataDir, (entry) => entry.startsWith(prefix) && entry.endsWith('.db'));
  return dedupePaths(paths).sort();
}

export function isAvailable(): boolean {
  const dataDir = getDataDir();
  return discoverDbPaths(dataDir).length > 0 || hasLegacyStorage(dataDir);
}

async function scanAllMessages(): Promise<Message[]> {
  const dataDir = getDataDir();
  const seenMsgKeys = new Set<string>();
  const sessionDirs = new Map<string, string | null>();
  const messages: Message[] = [];

  for (const dbPath of discoverDbPaths(dataDir)) {
    try {
      readSqliteDb(dbPath, seenMsgKeys, sessionDirs, messages);
    } catch (err) {
      console.error(`opencode: read error (${dbPath}):`, (err as Error).message);
    }
  }

  await readLegacyStorage(dataDir, seenMsgKeys, sessionDirs, messages);
  return messages;
}

export async function readSessions(): Promise<UsageResult> {
  return buildUsageResult(await scanAllMessages());
}

export async function getProjects(): Promise<ProjectsResult> {
  return buildProjectsResult(await scanAllMessages());
}

const source: Source = { name, isAvailable, readSessions, getProjects };
export default source;
