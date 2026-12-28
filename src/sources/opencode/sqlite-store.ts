/**
 * OpenCode SQLite reader (v1 `message`, v2 `session_message`, and legacy session aggregates).
 */
import { cwdToProjectName } from '../../util';
import {
  createMessage,
  getSqliteTableColumns,
  openReadOnlySqlite,
  safeCost,
  safeNumber,
} from '../common';
import { buildMessageFromPayload, decodeJsonColumn, parseModelValue } from './payload';
import type { Message } from '../../types';

export function readSqliteDb(
  dbPath: string,
  seenMsgKeys: Set<string>,
  sessionDirs: Map<string, string | null>,
  messages: Message[],
): void {
  using db = openReadOnlySqlite(dbPath);
  const sessionsWithMessageRows = new Set<string>();

  const sessionCols = getSqliteTableColumns(db, 'session');
  const sessionV2Cols = getSqliteTableColumns(db, 'session_v2');
  const messageCols = getSqliteTableColumns(db, 'message');
  const sessionMessageCols = getSqliteTableColumns(db, 'session_message');

  // Collect session directory mappings from both v2 and v1
  if (sessionV2Cols.has('id') && sessionV2Cols.has('directory')) {
    const rows = db.prepare('SELECT id, directory FROM session_v2').all() as Array<{
      id: string;
      directory: string | null;
    }>;
    for (const row of rows) {
      if (row.id) sessionDirs.set(row.id, row.directory);
    }
  }
  if (sessionCols.has('id') && sessionCols.has('directory')) {
    const rows = db.prepare('SELECT id, directory FROM session').all() as Array<{
      id: string;
      directory: string | null;
    }>;
    for (const row of rows) {
      if (row.id && !sessionDirs.has(row.id)) {
        sessionDirs.set(row.id, row.directory);
      }
    }
  }

  // 1.x `message` table (read first so pre-upgrade history takes priority on upgraded DBs)
  if (messageCols.has('id') && messageCols.has('session_id') && messageCols.has('data')) {
    const hasTime = messageCols.has('time_created');
    const sql = `SELECT id, session_id, ${hasTime ? 'time_created' : 'NULL AS time_created'}, data
                 FROM message${hasTime ? ' ORDER BY time_created' : ''}`;
    const rows = db.prepare(sql).all() as Array<{
      id: string;
      session_id: string;
      time_created: string | number | null;
      data: Uint8Array | string | null;
    }>;

    for (const row of rows) {
      const data = decodeJsonColumn(row.data);
      if (!data || data.role !== 'assistant') continue;
      const msg = buildMessageFromPayload(data, sessionDirs.get(row.session_id), row.time_created);
      if (!msg) continue;

      const key = `${row.session_id}:${row.id}`;
      if (seenMsgKeys.has(key)) continue;
      seenMsgKeys.add(key);
      sessionsWithMessageRows.add(row.session_id);
      messages.push(msg);
    }
  }

  // 2.x `session_message` table (assistant + compaction)
  if (
    sessionMessageCols.has('id') &&
    sessionMessageCols.has('session_id') &&
    sessionMessageCols.has('type') &&
    sessionMessageCols.has('data')
  ) {
    const hasTime = sessionMessageCols.has('time_created');
    const sql = `SELECT id, session_id, type, ${hasTime ? 'time_created' : 'NULL AS time_created'}, data
                 FROM session_message
                 WHERE type IN ('assistant', 'compaction')${hasTime ? ' ORDER BY time_created' : ''}`;
    const rows = db.prepare(sql).all() as Array<{
      id: string;
      session_id: string;
      type: string;
      time_created: string | number | null;
      data: Uint8Array | string | null;
    }>;

    for (const row of rows) {
      const key = `${row.session_id}:${row.id}`;
      if (seenMsgKeys.has(key)) continue;
      const data = decodeJsonColumn(row.data);
      if (!data) continue;
      const msg = buildMessageFromPayload(data, sessionDirs.get(row.session_id), row.time_created);
      if (!msg) continue;

      seenMsgKeys.add(key);
      sessionsWithMessageRows.add(row.session_id);
      messages.push(msg);
    }
  }

  // Legacy session-aggregate fallback (for older schemas storing tokens directly on session/session_v2)
  const aggregateTables: Array<{ name: string; cols: Set<string> }> = [
    { name: 'session', cols: sessionCols },
    { name: 'session_v2', cols: sessionV2Cols },
  ];

  for (const tbl of aggregateTables) {
    if (!tbl.cols.has('tokens_input') || !tbl.cols.has('tokens_output')) continue;

    const idExpr = tbl.cols.has('id') ? 'id' : 'NULL AS id';
    const dirExpr = tbl.cols.has('directory') ? 'directory' : 'NULL AS directory';
    const modelExpr = tbl.cols.has('model') ? 'model' : 'NULL AS model';
    const crExpr = tbl.cols.has('tokens_cache_read') ? 'tokens_cache_read' : '0 AS tokens_cache_read';
    const cwExpr = tbl.cols.has('tokens_cache_write') ? 'tokens_cache_write' : '0 AS tokens_cache_write';
    const rsExpr = tbl.cols.has('tokens_reasoning') ? 'tokens_reasoning' : '0 AS tokens_reasoning';
    const costExpr = tbl.cols.has('cost') ? 'cost' : '0 AS cost';
    const timeExpr = tbl.cols.has('time_created') ? 'time_created' : 'NULL AS time_created';
    const orderClause = tbl.cols.has('time_created') ? ' ORDER BY time_created' : '';

    const rows = db
      .prepare(
        `SELECT ${idExpr}, ${dirExpr}, ${modelExpr},
                tokens_input, tokens_output,
                ${crExpr}, ${cwExpr}, ${rsExpr}, ${costExpr}, ${timeExpr}
         FROM ${tbl.name}
         WHERE tokens_input > 0 OR tokens_output > 0${orderClause}`,
      )
      .all() as Array<{
      id: string | null;
      directory: string | null;
      model: string | Uint8Array | null;
      tokens_input: number;
      tokens_output: number;
      tokens_cache_read: number;
      tokens_cache_write: number;
      tokens_reasoning: number;
      cost: number;
      time_created: string | number | null;
    }>;

    for (const row of rows) {
      if (row.id && sessionsWithMessageRows.has(row.id)) continue;
      const model = parseModelValue(row.model);
      const projectName = row.directory ? cwdToProjectName(row.directory) : null;
      const outputTokens = safeNumber(row.tokens_output) + safeNumber(row.tokens_reasoning);

      if (row.id) sessionsWithMessageRows.add(row.id);

      messages.push(
        createMessage({
          timestamp: row.time_created,
          project: projectName,
          role: 'assistant',
          inputTokens: safeNumber(row.tokens_input),
          outputTokens,
          cacheWriteTokens: safeNumber(row.tokens_cache_write),
          cacheReadTokens: safeNumber(row.tokens_cache_read),
          model,
          cost: safeCost(row.cost),
        }),
      );
    }
  }
}
