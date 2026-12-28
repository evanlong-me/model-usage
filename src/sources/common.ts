/**
 * Shared utilities for all data sources.
 */
import fs from 'fs-extra';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type {
  Message,
  Totals,
  FinalizedTotals,
  UsageResult,
  ProjectsResult,
  TokenCounts,
} from '../types';

// ─── General helpers ─────────────────────────────────────────────

/** Coerce a value to a non-negative truncated integer, or 0. */
export function safeNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

/** Check synchronously whether a path exists and is a directory. */
export function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Deduplicate file/directory paths resolving symlinks when possible. */
export function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    let key: string;
    try {
      key = fs.realpathSync(p);
    } catch {
      key = path.resolve(p);
    }
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}

/** Coerce a value to a positive finite cost in USD, or 0. */
export function safeCost(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Return true when any token counter is positive. */
export function hasAnyTokens(tokens: TokenCounts): boolean {
  return (
    tokens.inputTokens > 0 ||
    tokens.outputTokens > 0 ||
    tokens.cacheWriteTokens > 0 ||
    tokens.cacheReadTokens > 0
  );
}

/** List matching regular files directly inside a directory synchronously. */
export function listFilesSync(
  dirPath: string,
  predicate: (filename: string) => boolean,
): string[] {
  if (!isDirectory(dirPath)) return [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return [];
  }

  const out: string[] = [];
  for (const entry of entries) {
    if (!predicate(entry)) continue;
    const fullPath = path.join(dirPath, entry);
    try {
      if (fs.statSync(fullPath).isFile()) out.push(fullPath);
    } catch {
      // skip unreadable entry
    }
  }
  return out;
}

export interface CollectFilesOptions {
  skipDirs?: ReadonlySet<string>;
  onError?: (targetPath: string, err: Error) => void;
}

async function collectFilesInto(
  dirPath: string,
  predicate: (filename: string) => boolean,
  options: CollectFilesOptions | undefined,
  out: string[],
): Promise<void> {
  if (!(await fs.pathExists(dirPath))) return;
  let entries: string[];
  try {
    entries = await fs.readdir(dirPath);
  } catch (err) {
    options?.onError?.(dirPath, err as Error);
    return;
  }

  for (const entry of entries) {
    if (options?.skipDirs?.has(entry)) continue;
    const fullPath = path.join(dirPath, entry);
    try {
      const stat = await fs.stat(fullPath);
      if (stat.isDirectory()) {
        await collectFilesInto(fullPath, predicate, options, out);
      } else if (predicate(entry)) {
        out.push(fullPath);
      }
    } catch (err) {
      options?.onError?.(fullPath, err as Error);
    }
  }
}

/** Recursively collect matching files under a directory. */
export async function collectFiles(
  dirPath: string,
  predicate: (filename: string) => boolean,
  options?: CollectFilesOptions,
): Promise<string[]> {
  const out: string[] = [];
  await collectFilesInto(dirPath, predicate, options, out);
  return out;
}

/** Open a SQLite database read-only, retrying immutable=1 if cleanly closed WAL lacks sidecars. */
export function openReadOnlySqlite(dbPath: string): DatabaseSync {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (err) {
    if (!fs.existsSync(`${dbPath}-wal`)) {
      const uri = `${pathToFileURL(path.resolve(dbPath)).href}?immutable=1`;
      return new DatabaseSync(uri, { readOnly: true });
    }
    throw err;
  }
}

/** Check whether a table exists in the given SQLite database. */
export function sqliteTableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .get(tableName) as { ok?: number } | undefined;
  return !!row;
}

/** Return the set of column names for a SQLite table, or an empty set if missing/invalid. */
export function getSqliteTableColumns(db: DatabaseSync, tableName: string): Set<string> {
  const cols = new Set<string>();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tableName)) return cols;
  if (!sqliteTableExists(db, tableName)) return cols;

  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name?: string }>;
  for (const row of rows) {
    if (typeof row.name === 'string') cols.add(row.name);
  }
  return cols;
}

// ─── Totals helpers ──────────────────────────────────────────────

export function createTotals(): Totals {
  return {
    messageCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    models: new Set(),
  };
}

export function finalizeTotals(totals: Totals): FinalizedTotals {
  return {
    messageCount: totals.messageCount,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    cacheReadTokens: totals.cacheReadTokens,
    distinctModels: Array.from(totals.models),
  };
}

// ─── Message helpers ─────────────────────────────────────────────

interface CreateMessageParams {
  timestamp?: string | number | Date | null;
  project?: string | null;
  role?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  model?: string | null;
  cost?: number;
}

function normalizeTimestamp(ts: string | number | Date | null | undefined): string | null {
  if (ts === null || ts === undefined) return null;
  let date: Date;
  if (typeof ts === 'number') {
    if (!Number.isFinite(ts) || ts <= 0) return null;
    const ms = ts < 1e12 ? ts * 1000 : ts;
    date = new Date(ms);
  } else {
    date = ts instanceof Date ? ts : new Date(ts);
  }
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function createMessage(params: CreateMessageParams): Message {
  return {
    timestamp: normalizeTimestamp(params.timestamp),
    project: params.project || 'unknown',
    role: params.role || null,
    inputTokens: params.inputTokens || 0,
    outputTokens: params.outputTokens || 0,
    cacheWriteTokens: params.cacheWriteTokens || 0,
    cacheReadTokens: params.cacheReadTokens || 0,
    model: params.model || null,
    cost: params.cost || 0,
  };
}

export function accumulateTotals(totals: Totals, msg: Message): void {
  totals.messageCount++;
  totals.inputTokens += msg.inputTokens;
  totals.outputTokens += msg.outputTokens;
  totals.cacheWriteTokens += msg.cacheWriteTokens;
  totals.cacheReadTokens += msg.cacheReadTokens;
  if (msg.model) totals.models.add(msg.model);
}

// ─── Result builders ─────────────────────────────────────────────

/** Wrap a list of messages in a UsageResult with accumulated totals. */
export function buildUsageResult(messages: Message[]): UsageResult {
  const totals = createTotals();
  for (const m of messages) accumulateTotals(totals, m);
  return { messages, totals: finalizeTotals(totals) };
}

/** Aggregate per-project message counts from a list of messages. */
export function buildProjectsResult(messages: Message[]): ProjectsResult {
  const projects: string[] = [];
  const messageCount: Record<string, number> = {};

  for (const m of messages) {
    if (!projects.includes(m.project)) projects.push(m.project);
    messageCount[m.project] = (messageCount[m.project] || 0) + 1;
  }

  return { projects: projects.sort(), messageCount };
}
