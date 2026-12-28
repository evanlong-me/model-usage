import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as opencode from '../../dist/sources/opencode';
import { createTempRoot, removeTempRoot, withEnv } from '../helpers/env';
import { writeJson } from '../helpers/fs';

let tmpRoot = '';

before(() => {
  tmpRoot = createTempRoot('model-usage-opencode-');
});

after(() => {
  removeTempRoot(tmpRoot);
});

describe('opencode source', () => {
  it('supports OPENCODE_DATA_DIR, v1 message, v2 session_message (assistant+compaction), mixed dedup, legacy aggregate fallback, and legacy storage JSON', async () => {
    const dataDir = path.join(tmpRoot, 'opencode-data');
    fs.mkdirSync(dataDir, { recursive: true });

    const dbPath = path.join(dataDir, 'opencode.db');
    {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE session (id TEXT, directory TEXT, model TEXT, tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, tokens_reasoning INTEGER, cost REAL, time_created INTEGER);
        CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
        CREATE TABLE session_v2 (id TEXT, directory TEXT);
        CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
      `);
      // Session s1 has message rows (should NOT also emit aggregate fallback)
      db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        's1', '/repos/oc-v1', '{"id":"deepseek-v4-pro"}', 9999, 9999, 0, 0, 0, 9.99, 1796112000000,
      );
      // Session s-agg has NO message rows (should emit aggregate fallback)
      db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        's-agg', '/repos/oc-agg', '{"id":"deepseek-v4-pro"}', 50, 20, 10, 5, 10, 0.05, 1796112100000,
      );
      // v1 message m1
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
        'm1',
        's1',
        1796112200000,
        JSON.stringify({
          role: 'assistant',
          modelID: 'deepseek-v4-pro',
          cost: 0.12,
          tokens: { input: 200, output: 50, reasoning: 20, cache: { read: 100, write: 10 } },
          time: { created: 1796112200000 },
        }),
      );
      // v2 session + overlapping m1 (must dedup) + new assistant m2 + compaction m3
      db.prepare('INSERT INTO session_v2 VALUES (?, ?)').run('s1', '/repos/oc-v1');
      db.prepare('INSERT INTO session_v2 VALUES (?, ?)').run('s2', '/repos/oc-v2');
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(
        'm1',
        's1',
        'assistant',
        1796112200000,
        JSON.stringify({ model: { id: 'other-model' }, cost: 99, tokens: { input: 999, output: 999 } }),
      );
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(
        'm2',
        's2',
        'assistant',
        1796112300000,
        JSON.stringify({
          model: { id: 'claude-sonnet-5', providerID: 'anthropic' },
          cost: 0.25,
          tokens: { input: 300, output: 40, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1796112300000 },
        }),
      );
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(
        'm3',
        's2',
        'compaction',
        1796112400000,
        JSON.stringify({
          model: { id: 'claude-sonnet-5' },
          cost: 0.02,
          tokens: { input: 80, output: 20 },
          time: { created: 1796112400000 },
        }),
      );
      db.close();
    }

    // Legacy JSON storage
    writeJson(path.join(dataDir, 'storage', 'session', 'proj1', 'ses_json1.json'), {
      id: 'ses_json1',
      directory: '/repos/oc-json',
    });
    writeJson(path.join(dataDir, 'storage', 'message', 'ses_json1', 'msg_j1.json'), {
      id: 'msg_j1',
      sessionID: 'ses_json1',
      role: 'assistant',
      modelID: 'qwen-3-coder',
      cost: 0.01,
      tokens: { input: 70, output: 30 },
      time: { created: 1796112500000 },
    });

    await withEnv({ OPENCODE_DATA_DIR: dataDir }, async () => {
      assert.equal(opencode.isAvailable(), true);
      const { messages, totals } = await opencode.readSessions();
      assert.equal(messages.length, 5); // m1, m2, m3, s-agg, msg_j1
      assert.equal(totals.messageCount, 5);

      const m1 = messages.find((m) => m.inputTokens === 200);
      assert.ok(m1);
      assert.equal(m1.project, 'oc-v1');
      assert.equal(m1.outputTokens, 70); // 50 + reasoning 20
      assert.equal(m1.cost, 0.12);

      const mAgg = messages.find((m) => m.project === 'oc-agg');
      assert.ok(mAgg);
      assert.equal(mAgg.inputTokens, 50);
      assert.equal(mAgg.outputTokens, 30); // 20 + reasoning 10

      const mV2 = messages.find((m) => m.inputTokens === 300);
      assert.ok(mV2);
      assert.equal(mV2.project, 'oc-v2');
      assert.equal(mV2.model, 'claude-sonnet-5');

      const mComp = messages.find((m) => m.inputTokens === 80);
      assert.ok(mComp);
      assert.equal(mComp.project, 'oc-v2');

      const mJson = messages.find((m) => m.project === 'oc-json');
      assert.ok(mJson);
      assert.equal(mJson.model, 'qwen-3-coder');
    });
  });
});
