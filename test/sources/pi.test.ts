import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as pi from '../../dist/sources/pi';
import { createTempRoot, removeTempRoot, withEnv } from '../helpers/env';
import { writeJsonl } from '../helpers/fs';

let tmpRoot = '';

before(() => {
  tmpRoot = createTempRoot('model-usage-pi-');
});

after(() => {
  removeTempRoot(tmpRoot);
});

describe('pi source', () => {
  it('supports PI_CODING_AGENT_DIR/SESSION_DIR, assistant-only filter, cache_warm, fork dedup, and totals', async () => {
    const agentDir = path.join(tmpRoot, 'pi-agent');
    const customDir = path.join(tmpRoot, 'pi-custom');

    writeJsonl(path.join(agentDir, 'sessions', '--proj--', 'parent.jsonl'), [
      { type: 'session', version: 3, id: 'p1', timestamp: '2026-12-05T10:00:00.000Z', cwd: '/repos/pi-app' },
      // User message with bogus usage must be skipped
      {
        type: 'message',
        id: 'u1',
        timestamp: '2026-12-05T10:00:01.000Z',
        message: { role: 'user', usage: { input: 999, output: 999 } },
      },
      // Assistant message (reasoning is subset of output)
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-12-05T10:00:05.000Z',
        message: {
          role: 'assistant',
          model: 'deepseek-v4-pro',
          usage: { input: 100, output: 60, reasoning: 20, cacheRead: 40, cacheWrite: 10, cost: { total: 0.04 } },
        },
      },
      // Pi 1.8.0+ cache_warm pure cache write
      {
        type: 'usage',
        id: 'w1',
        kind: 'cache_warm',
        timestamp: '2026-12-05T10:01:00.000Z',
        model: 'deepseek-v4-pro',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 5000, cost: { total: 0.02 } },
      },
    ]);

    // Forked session in custom dir repeating a1 + adding a2
    writeJsonl(path.join(customDir, 'fork.jsonl'), [
      {
        type: 'session',
        version: 3,
        id: 'f1',
        timestamp: '2026-12-05T10:02:00.000Z',
        cwd: '/repos/pi-app',
        parentSession: '/path/to/parent.jsonl',
      },
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-12-05T10:00:05.000Z',
        message: {
          role: 'assistant',
          model: 'deepseek-v4-pro',
          usage: { input: 100, output: 60, cacheRead: 40, cacheWrite: 10, cost: { total: 0.04 } },
        },
      },
      {
        type: 'message',
        id: 'a2',
        timestamp: '2026-12-05T10:03:00.000Z',
        message: {
          role: 'assistant',
          model: 'deepseek-v4-pro',
          usage: { input: 200, output: 50, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
        },
      },
    ]);

    await withEnv({ PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: customDir }, async () => {
      assert.equal(pi.isAvailable(), true);
      const { messages, totals } = await pi.readSessions();
      assert.equal(messages.length, 3); // a1, w1, a2
      assert.equal(totals.messageCount, 3);
      assert.equal(totals.inputTokens, 300);
      assert.equal(totals.outputTokens, 110); // 60 + 50 (reasoning not double-counted)
      assert.equal(totals.cacheWriteTokens, 5010);
      assert.equal(totals.cacheReadTokens, 40);

      const proj = await pi.getProjects();
      assert.deepEqual(proj.projects, ['pi-app']);
      assert.equal(proj.messageCount['pi-app'], 3);
    });
  });
});
