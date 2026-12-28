/**
 * Antigravity SQLite conversation database parser.
 */
import path from 'path';
import fs from 'fs-extra';
import type { DatabaseSync } from 'node:sqlite';
import { cwdToProjectName } from '../../util';
import { openReadOnlySqlite, sqliteTableExists } from '../common';
import {
  decodePackedVarints,
  decodeProtoFields,
  decodeProtoTimestamp,
  decodeUtf8Lossy,
  getFirstBytes,
  getFirstField,
  getLastText,
  getLastVarint,
  toUint8Array,
} from './proto';
import { extractModelEnum, resolveGenModel } from './models';
import {
  isZeroUsage,
  parseModelUsage,
  parseRetryUsages,
  tryClaimUsage,
  usageIdentityKeys,
  usageToMessage,
  type ModelUsageStats,
} from './usage';
import type { Message } from '../../types';

function fileUriToPath(uri: string | null | undefined): string | null {
  if (!uri || !uri.toLowerCase().startsWith('file://')) return null;
  const withoutScheme = uri.slice('file://'.length);
  try {
    let decoded = decodeURIComponent(withoutScheme);
    // Windows file:///C:/path -> C:/path
    if (/^\/[A-Za-z]:[\\/]/.test(decoded)) {
      decoded = decoded.slice(1);
    }
    return decoded || null;
  } catch {
    return withoutScheme || null;
  }
}

function isInternalGeminiPath(p: string): boolean {
  return /[\\/]\.gemini([\\/]|$)/i.test(p);
}

function extractProjectName(db: DatabaseSync, dbPath: string, sessionId: string): string | null {
  // 1. trajectory_metadata_blob workspace URI
  if (sqliteTableExists(db, 'trajectory_metadata_blob')) {
    try {
      const rows = db
        .prepare('SELECT data FROM trajectory_metadata_blob ORDER BY rowid ASC')
        .all() as Array<{ data: Uint8Array | string | null }>;

      for (const row of rows) {
        const buf = toUint8Array(row.data);
        if (!buf) continue;
        const fields = decodeProtoFields(buf);
        const wsBytes = getFirstBytes(fields, 1);
        if (wsBytes) {
          const wsFields = decodeProtoFields(wsBytes);
          const folder = fileUriToPath(getLastText(wsFields, 1)) ?? fileUriToPath(getLastText(wsFields, 2));
          if (folder) return cwdToProjectName(folder);
        }
        const uri7 = fileUriToPath(getLastText(fields, 7));
        if (uri7) return cwdToProjectName(uri7);
      }

      // Fallback: first non-.gemini file:/// URI in blob text
      for (const row of rows) {
        const buf = toUint8Array(row.data);
        if (!buf) continue;
        const text = decodeUtf8Lossy(buf);
        const matches = text.match(/file:\/\/\/[^\x00-\x1F\x7F"'\s]+/gi);
        if (!matches) continue;
        for (const m of matches) {
          const p = fileUriToPath(m);
          if (p && !isInternalGeminiPath(p)) {
            return cwdToProjectName(p);
          }
        }
      }
    } catch {
      // fall through
    }
  }

  // 2. Sibling <sessionId>.meta JSON (Antigravity ACP)
  const metaPath = path.join(path.dirname(dbPath), `${sessionId}.meta`);
  try {
    if (fs.existsSync(metaPath)) {
      const meta = fs.readJsonSync(metaPath) as { cwd?: unknown };
      if (typeof meta.cwd === 'string' && meta.cwd.trim()) {
        return cwdToProjectName(meta.cwd);
      }
    }
  } catch {
    // ignore malformed meta
  }

  // 3. Fallback: first run_command Cwd from steps metadata Field 4 (ToolCallMetadata)
  if (sqliteTableExists(db, 'steps')) {
    try {
      const rows = db
        .prepare('SELECT metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC')
        .all() as Array<{ metadata: Uint8Array | string | null }>;

      for (const row of rows) {
        const buf = toUint8Array(row.metadata);
        if (!buf) continue;
        const fields = decodeProtoFields(buf);
        const tcBytes = getFirstBytes(fields, 4);
        if (!tcBytes) continue;
        const tcFields = decodeProtoFields(tcBytes);
        const toolName = getLastText(tcFields, 2);
        if (toolName !== 'run_command') continue;
        const argsJson = getLastText(tcFields, 3);
        if (!argsJson) continue;
        try {
          const args = JSON.parse(argsJson) as { Cwd?: unknown };
          if (typeof args.Cwd === 'string' && args.Cwd.trim() && !isInternalGeminiPath(args.Cwd)) {
            return cwdToProjectName(args.Cwd);
          }
        } catch {
          // ignore malformed argumentsJson
        }
      }
    } catch {
      // ignore
    }
  }

  return null;
}

function readTrajectoryTimestamp(db: DatabaseSync): string | null {
  if (!sqliteTableExists(db, 'trajectory_metadata_blob')) return null;
  try {
    const rows = db
      .prepare('SELECT data FROM trajectory_metadata_blob ORDER BY rowid ASC')
      .all() as Array<{ data: Uint8Array | string | null }>;
    for (const row of rows) {
      const buf = toUint8Array(row.data);
      if (!buf) continue;
      const fields = decodeProtoFields(buf);
      const ts = decodeProtoTimestamp(getFirstField(fields, 2));
      if (ts) return ts;
    }
  } catch {
    // ignore
  }
  return null;
}

interface ParsedStep {
  idx: number;
  startTimestamp: string | null;
  timestamp: string | null;
  model: string | null;
  modelId: number | null;
  usage: ModelUsageStats | null;
  retries: ModelUsageStats[];
}

function readSteps(db: DatabaseSync): ParsedStep[] {
  if (!sqliteTableExists(db, 'steps')) return [];
  const out: ParsedStep[] = [];
  const rows = db
    .prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC')
    .all() as Array<{ idx: number; metadata: Uint8Array | string | null }>;

  for (const row of rows) {
    const buf = toUint8Array(row.metadata);
    if (!buf) continue;
    const fields = decodeProtoFields(buf);

    const createdAt = decodeProtoTimestamp(getFirstField(fields, 1));
    const completedAt = decodeProtoTimestamp(getFirstField(fields, 8));
    const startTimestamp = createdAt ?? completedAt;
    const timestamp = completedAt ?? createdAt;

    let model: string | null = null;
    let modelId: number | null = null;
    const modelInfoBytes = getFirstBytes(fields, 24);
    if (modelInfoBytes) {
      const infoFields = decodeProtoFields(modelInfoBytes);
      model = getLastText(infoFields, 12) ?? getLastText(infoFields, 8);
      const rawId = getLastVarint(infoFields, 1);
      if (rawId !== undefined && rawId > 0n) modelId = Number(rawId);
    }

    const usageBytes = getFirstBytes(fields, 9);
    const usage = usageBytes ? parseModelUsage(usageBytes) : null;
    const retries = parseRetryUsages(fields, 28, usage);

    out.push({ idx: row.idx, startTimestamp, timestamp, model, modelId, usage, retries });
  }

  return out;
}

export function parseConversationDb(dbPath: string, seenIds: Set<string>): Message[] {
  const messages: Message[] = [];
  let fileMtime: string | null = null;
  try {
    fileMtime = fs.statSync(dbPath).mtime.toISOString();
  } catch {
    fileMtime = null;
  }

  using db = openReadOnlySqlite(dbPath);
  if (!sqliteTableExists(db, 'gen_metadata')) {
    return messages;
  }

  const sessionId = path.basename(dbPath, '.db');
  const project = extractProjectName(db, dbPath, sessionId);
  const trajectoryTimestamp = readTrajectoryTimestamp(db);

  const steps = readSteps(db);
  const stepTimestamps = new Map<number, string>();
  for (const step of steps) {
    if (step.startTimestamp) stepTimestamps.set(step.idx, step.startTimestamp);
  }

  const coveredSteps = new Set<string>();
  let currentModel: string | null = null;

  const genRows = db
    .prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC')
    .all() as Array<{ idx: number; data: Uint8Array | string | null }>;

  for (const row of genRows) {
    const buf = toUint8Array(row.data);
    if (!buf) continue;
    const rootFields = decodeProtoFields(buf);
    const stepIndices = decodePackedVarints(rootFields, 2);
    for (const sIdx of stepIndices) {
      coveredSteps.add(`step:${sessionId}:${sIdx}`);
    }

    const chatBytes = getFirstBytes(rootFields, 1);
    if (!chatBytes) continue;
    const chatFields = decodeProtoFields(chatBytes);

    const rawModelId = getLastVarint(chatFields, 3);
    const modelId = rawModelId !== undefined && rawModelId > 0n ? Number(rawModelId) : null;
    const usageBytes = getFirstBytes(chatFields, 4);
    const usage = usageBytes ? parseModelUsage(usageBytes) : null;
    const retries = parseRetryUsages(chatFields, 17, usage);

    const displayName = getLastText(chatFields, 21);
    const modelEnum = extractModelEnum(chatFields);
    const configId = getLastText(chatFields, 19);

    const resolvedModel = resolveGenModel(
      displayName,
      modelEnum,
      configId,
      modelId,
      usage?.modelId ?? null,
    );
    if (resolvedModel) currentModel = resolvedModel;

    let createdAt: string | null = null;
    const startMetaBytes = getFirstBytes(chatFields, 9);
    if (startMetaBytes) {
      const startMetaFields = decodeProtoFields(startMetaBytes);
      createdAt = decodeProtoTimestamp(getFirstField(startMetaFields, 4));
    }
    const firstStepTs = stepIndices.length > 0 ? (stepTimestamps.get(stepIndices[0]) ?? null) : null;
    const timestamp = createdAt ?? firstStepTs ?? trajectoryTimestamp ?? fileMtime;

    if (usage && !isZeroUsage(usage) && tryClaimUsage(usage, seenIds)) {
      const msg = usageToMessage(usage, timestamp, project, currentModel);
      if (msg) messages.push(msg);
    }
    for (const retry of retries) {
      if (!isZeroUsage(retry) && tryClaimUsage(retry, seenIds)) {
        const msg = usageToMessage(retry, timestamp, project, currentModel);
        if (msg) messages.push(msg);
      }
    }
  }

  // Emit step-level usage (e.g. context compaction steps) not already covered by gen_metadata
  for (const step of steps) {
    const stepKey = `step:${sessionId}:${step.idx}`;
    const isStepCovered = coveredSteps.has(stepKey);
    const stepModel =
      resolveGenModel(null, null, step.model, step.modelId, step.usage?.modelId ?? null) ??
      currentModel;
    const timestamp = step.timestamp ?? trajectoryTimestamp ?? fileMtime;

    if (step.usage && !isStepCovered && !isZeroUsage(step.usage) && tryClaimUsage(step.usage, seenIds)) {
      const msg = usageToMessage(step.usage, timestamp, project, stepModel);
      if (msg) messages.push(msg);
    }
    for (const retry of step.retries) {
      const keys = usageIdentityKeys(retry);
      if (keys.length === 0 && isStepCovered) continue;
      if (!isZeroUsage(retry) && tryClaimUsage(retry, seenIds)) {
        const msg = usageToMessage(retry, timestamp, project, stepModel);
        if (msg) messages.push(msg);
      }
    }
  }

  return messages;
}
