import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as grok from '../../dist/sources/grok';
import { createTempRoot, removeTempRoot, withEnv } from '../helpers/env';
import { writeJson, writeJsonl } from '../helpers/fs';

let tmpRoot = '';

before(() => {
  tmpRoot = createTempRoot('model-usage-grok-');
});

after(() => {
  removeTempRoot(tmpRoot);
});

describe('grok source', () => {
  it('supports GROK_HOME, agent-host usage.json dedup over sessions/, updates.jsonl modelUsage & ticks, and grok.db LEFT JOIN', async () => {
    const grokHome = path.join(tmpRoot, 'grok-home');

    // Session dir s1 (covered by agent-host usage.json — updates.jsonl must be skipped)
    writeJson(path.join(grokHome, 'sessions', '%2Frepos%2Fgrok-ah', 's1', 'summary.json'), {
      info: { id: 's1', cwd: '/repos/grok-ah' },
      current_model_id: 'grok-4.7-build',
    });
    writeJsonl(path.join(grokHome, 'sessions', '%2Frepos%2Fgrok-ah', 's1', 'updates.jsonl'), [
      {
        timestamp: '2026-12-04T10:00:00Z',
        params: {
          sessionId: 's1',
          update: {
            sessionUpdate: 'turn_completed',
            usage: { inputTokens: 9999, outputTokens: 9999, costUsdTicks: 9e10 },
          },
        },
      },
    ]);
    writeJson(path.join(grokHome, 'agent-host', 'sessions', 's1', 'usage.json'), {
      session: { primaryModelId: 'grok-4.7-build' },
      turns: [
        {
          turnId: 't1',
          endedAt: '2026-12-04T10:00:00Z',
          inputTokens: 1000,
          cachedReadTokens: 400,
          cacheCreationTokens: 100,
          outputTokens: 200,
          reasoningTokens: 50,
          costUsdTicks: 2_500_000_000, // $0.25
        },
      ],
    });

    // Session dir s2 (updates.jsonl only, with modelUsage split)
    writeJson(path.join(grokHome, 'sessions', '%2Frepos%2Fgrok-upd', 's2', 'summary.json'), {
      info: { id: 's2', cwd: '/repos/grok-upd' },
      current_model_id: 'grok-4.5-build',
    });
    writeJsonl(path.join(grokHome, 'sessions', '%2Frepos%2Fgrok-upd', 's2', 'updates.jsonl'), [
      {
        timestamp: '2026-12-04T11:00:00Z',
        params: {
          sessionId: 's2',
          _meta: { eventId: 'evt-1', agentTimestampMs: 1796382000000 },
          update: {
            sessionUpdate: 'turn_completed',
            usage: {
              modelUsage: {
                'grok-4.5-build': {
                  inputTokens: 500,
                  cachedReadTokens: 200,
                  cacheCreationTokens: 0,
                  outputTokens: 100,
                  reasoningTokens: 30,
                  costUsdTicks: 1_000_000_000, // $0.10
                },
              },
            },
          },
        },
      },
    ]);

    // Community grok.db with missing workspace row (must still emit via LEFT JOIN)
    const dbPath = path.join(grokHome, 'grok.db');
    fs.mkdirSync(grokHome, { recursive: true });
    {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE workspaces (id TEXT PRIMARY KEY, canonical_path TEXT);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, workspace_id TEXT, cwd_at_start TEXT);
        CREATE TABLE usage_events (model TEXT, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER, cost_micros INTEGER, created_at TEXT, session_id TEXT);
      `);
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run('db-s1', 'missing-ws', '/repos/grok-db');
      db.prepare('INSERT INTO usage_events VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        'grok-4.5', 120, 30, 150, 50_000, '2026-12-04T12:00:00Z', 'db-s1',
      );
      db.close();
    }

    await withEnv({ GROK_HOME: grokHome }, async () => {
      assert.equal(grok.isAvailable(), true);
      const { messages, totals } = await grok.readSessions();
      assert.equal(messages.length, 3);
      assert.equal(totals.messageCount, 3);

      const mAh = messages.find((m) => m.project === 'grok-ah');
      assert.ok(mAh);
      assert.equal(mAh.inputTokens, 500); // 1000 - 400 - 100
      assert.equal(mAh.cacheReadTokens, 400);
      assert.equal(mAh.cacheWriteTokens, 100);
      assert.equal(mAh.outputTokens, 200); // not 250!
      assert.equal(mAh.cost, 0.25);

      const mUpd = messages.find((m) => m.project === 'grok-upd');
      assert.ok(mUpd);
      assert.equal(mUpd.inputTokens, 300); // 500 - 200
      assert.equal(mUpd.outputTokens, 100); // not 130!
      assert.equal(mUpd.cost, 0.1);

      const mDb = messages.find((m) => m.project === 'grok-db');
      assert.ok(mDb);
      assert.equal(mDb.inputTokens, 120);
      assert.equal(mDb.cost, 0.05);
    });
  });
});
