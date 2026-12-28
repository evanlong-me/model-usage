/**
 * Community Grok CLI SQLite reader (`grok.db`).
 */
import fs from 'fs-extra';
import { cwdToProjectName } from '../../util';
import { createMessage, openReadOnlySqlite, safeNumber } from '../common';
import type { Message } from '../../types';

interface UsageRow {
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cost_micros: number;
  created_at: string | number;
  cwd_at_start: string | null;
  canonical_path: string | null;
}

export function readCommunitySqlite(dbPath: string, messages: Message[]): void {
  if (!fs.pathExistsSync(dbPath)) return;

  using db = openReadOnlySqlite(dbPath);
  const rows = db
    .prepare(
      `SELECT ue.model, ue.input_tokens, ue.output_tokens,
              ue.total_tokens, ue.cost_micros, ue.created_at,
              s.cwd_at_start, w.canonical_path
       FROM usage_events ue
       JOIN sessions s ON s.id = ue.session_id
       LEFT JOIN workspaces w ON w.id = s.workspace_id
       WHERE ue.input_tokens > 0 OR ue.output_tokens > 0
       ORDER BY ue.created_at`,
    )
    .all() as unknown as UsageRow[];

  for (const row of rows) {
    const cwd = row.canonical_path || row.cwd_at_start;
    const projectName = cwd ? cwdToProjectName(cwd) : null;

    messages.push(
      createMessage({
        timestamp: row.created_at,
        project: projectName,
        role: 'assistant',
        inputTokens: safeNumber(row.input_tokens),
        outputTokens: safeNumber(row.output_tokens),
        model: row.model || null,
        cost: (row.cost_micros || 0) / 1_000_000,
      }),
    );
  }
}
