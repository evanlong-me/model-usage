import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as antigravity from '../../dist/sources/antigravity';
import { createTempRoot, removeTempRoot, withEnv } from '../helpers/env';
import { writeJson } from '../helpers/fs';
import { pbBytes, pbGenMeta, pbString, pbTimestamp, pbUsage } from '../helpers/protobuf';

let tmpRoot = '';

before(() => {
  tmpRoot = createTempRoot('model-usage-antigravity-');
});

after(() => {
  removeTempRoot(tmpRoot);
});

describe('antigravity source', () => {
  it('parses SQLite/protobuf gen_metadata, retries, continuation model, steps compaction, .meta cwd, foreign DB skip, and cross-DB dedup', async () => {
    const home = path.join(tmpRoot, 'agy-home');
    const cliDir = path.join(home, '.gemini', 'antigravity-cli', 'conversations');
    const appDir = path.join(home, '.gemini', 'antigravity', 'conversations');
    fs.mkdirSync(cliDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });

    // Foreign DB (conversation_summaries.db) — must be skipped cleanly
    const summaryDbPath = path.join(cliDir, 'conversation_summaries.db');
    {
      const db = new DatabaseSync(summaryDbPath);
      db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT)');
      db.exec("INSERT INTO conversation_summaries VALUES ('abc', 'test')");
      db.close();
    }

    // Primary CLI DB
    const db1Path = path.join(cliDir, 'conv-1.db');
    {
      const db = new DatabaseSync(db1Path);
      db.exec(`
        CREATE TABLE trajectory_metadata_blob (data BLOB);
        CREATE TABLE gen_metadata (idx INTEGER, data BLOB);
        CREATE TABLE steps (idx INTEGER, metadata BLOB);
      `);
      // workspace URI in Field 1 -> Field 1, fallback ts in Field 2
      const trajBlob = Buffer.concat([
        pbBytes(1, pbString(1, 'file:///workspace/my-agy-app')),
        pbBytes(2, pbTimestamp('2026-12-01T10:00:00.000Z')),
      ]);
      db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(trajBlob);

      // Step 0 timestamp fallback for gen row 1
      const step0Meta = pbBytes(1, pbTimestamp('2026-12-01T10:05:00.000Z'));
      db.prepare('INSERT INTO steps VALUES (?, ?)').run(0, step0Meta);

      // Step 5 compaction usage (not covered by gen_metadata stepIndices)
      const step5Meta = Buffer.concat([
        pbBytes(8, pbTimestamp('2026-12-01T10:10:00.000Z')),
        pbBytes(9, pbUsage({ input: 500, output: 100, cacheRead: 200, responseId: 'resp-comp-1' })),
        pbBytes(24, pbString(12, 'gemini-3.8-flash-medium')),
      ]);
      db.prepare('INSERT INTO steps VALUES (?, ?)').run(5, step5Meta);

      // Gen 0: MODEL_PLACEHOLDER_M318, mirror retry (dropped) + distinct retry (kept)
      const primary0 = pbUsage({
        input: 1000,
        output: 200,
        cacheWrite: 50,
        cacheRead: 300,
        thinking: 80,
        response: 120,
        responseId: 'resp-1',
      });
      const mirror0 = pbUsage({
        input: 1000,
        output: 200,
        cacheWrite: 50,
        cacheRead: 300,
        thinking: 80,
        response: 120,
        responseId: 'resp-1',
      });
      const retry0 = pbUsage({ input: 400, output: 10, responseId: 'resp-1-retry' });
      const gen0 = pbGenMeta({
        stepIndices: [0],
        usage: primary0,
        retries: [mirror0, retry0],
        createdAt: '2026-12-01T10:01:00.000Z',
        modelEnum: 'MODEL_PLACEHOLDER_M318',
      });
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(0, gen0);

      // Gen 1: no model (inherits gemini-3.8-flash-high), uses step 0 timestamp fallback
      const primary1 = pbUsage({ input: 200, output: 0, thinking: 30, response: 70, responseId: 'resp-2' });
      const gen1 = pbGenMeta({
        stepIndices: [0],
        usage: primary1,
      });
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, gen1);

      // Gen 2: display name Field 21 -> claude-sonnet-4-6 (overrides placeholder M35)
      const primary2 = pbUsage({ input: 300, output: 50, responseId: 'resp-3' });
      const gen2 = pbGenMeta({
        usage: primary2,
        createdAt: '2026-12-01T10:08:00.000Z',
        displayName: 'Claude Sonnet 4.6',
        modelEnum: 'MODEL_PLACEHOLDER_M35',
      });
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(2, gen2);
      db.close();
    }

    // Second DB in appDir with ACP .meta cwd fallback + duplicate responseId 'resp-1' (must dedup)
    const db2Path = path.join(appDir, 'conv-2.db');
    {
      const db = new DatabaseSync(db2Path);
      db.exec('CREATE TABLE gen_metadata (idx INTEGER, data BLOB);');
      const dup = pbGenMeta({
        usage: pbUsage({ input: 1000, output: 200, responseId: 'resp-1' }),
        createdAt: '2026-12-01T10:01:00.000Z',
        modelEnum: 'MODEL_PLACEHOLDER_M16',
      });
      const unique = pbGenMeta({
        usage: pbUsage({ input: 111, output: 22, responseId: 'resp-acp-unique' }),
        createdAt: '2026-12-01T11:00:00.000Z',
        modelEnum: 'MODEL_PLACEHOLDER_M16',
      });
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(0, dup);
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, unique);
      db.close();
      writeJson(path.join(appDir, 'conv-2.meta'), { cwd: '/home/user/acp-project' });
    }

    await withEnv({ HOME: home }, async () => {
      assert.equal(antigravity.isAvailable(), true);
      const { messages, totals } = await antigravity.readSessions();
      // Expected: resp-1, resp-1-retry, resp-2, resp-3, resp-comp-1, resp-acp-unique = 6
      assert.equal(messages.length, 6);
      assert.equal(totals.messageCount, 6);

      const m1 = messages.find((m) => m.inputTokens === 1000);
      assert.ok(m1);
      assert.equal(m1.project, 'my-agy-app');
      assert.equal(m1.model, 'gemini-3.8-flash-high');
      assert.equal(m1.outputTokens, 200);
      assert.equal(m1.cacheWriteTokens, 50);
      assert.equal(m1.cacheReadTokens, 300);

      const mRetry = messages.find((m) => m.inputTokens === 400);
      assert.ok(mRetry, 'distinct retry must be kept');

      const mInherited = messages.find((m) => m.inputTokens === 200);
      assert.ok(mInherited);
      assert.equal(mInherited.model, 'gemini-3.8-flash-high');
      assert.equal(mInherited.outputTokens, 100); // response 70 + thinking 30
      assert.equal(mInherited.timestamp, '2026-12-01T10:05:00.000Z');

      const mSonnet = messages.find((m) => m.inputTokens === 300);
      assert.ok(mSonnet);
      assert.equal(mSonnet.model, 'claude-sonnet-4-6');

      const mComp = messages.find((m) => m.inputTokens === 500);
      assert.ok(mComp);
      assert.equal(mComp.model, 'gemini-3.8-flash-medium');

      const mAcp = messages.find((m) => m.inputTokens === 111);
      assert.ok(mAcp);
      assert.equal(mAcp.project, 'acp-project');
      assert.equal(mAcp.model, 'gemini-3.1-pro');

      const proj = await antigravity.getProjects();
      assert.deepEqual(proj.projects, ['acp-project', 'my-agy-app']);
      assert.equal(proj.messageCount['my-agy-app'], 5);
      assert.equal(proj.messageCount['acp-project'], 1);
    });

    // ANTIGRAVITY_DATA_DIR override
    const customRoot = path.join(tmpRoot, 'agy-custom');
    fs.mkdirSync(path.join(customRoot, 'conversations'), { recursive: true });
    fs.copyFileSync(db2Path, path.join(customRoot, 'conversations', 'conv-2.db'));
    writeJson(path.join(customRoot, 'conversations', 'conv-2.meta'), { cwd: '/tmp/custom-proj' });
    await withEnv({ HOME: path.join(tmpRoot, 'empty-home'), ANTIGRAVITY_DATA_DIR: customRoot }, async () => {
      assert.equal(antigravity.isAvailable(), true);
      const { messages } = await antigravity.readSessions();
      assert.equal(messages.length, 2);
      assert.equal(messages[0].project, 'custom-proj');
    });
  });
});
