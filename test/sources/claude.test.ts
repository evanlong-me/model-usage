import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as claude from '../../dist/sources/claude';
import { createTempRoot, removeTempRoot, withEnv } from '../helpers/env';
import { writeJsonl } from '../helpers/fs';

let tmpRoot = '';

before(() => {
  tmpRoot = createTempRoot('model-usage-claude-');
});

after(() => {
  removeTempRoot(tmpRoot);
});

describe('claude source', () => {
  it('supports CLAUDE_CONFIG_DIR, recursive subagents, streaming dedup, cache splits, advisor_message, synthetic filter, and totals', async () => {
    const cfgDir = path.join(tmpRoot, 'claude-cfg');
    const projDir = path.join(cfgDir, 'projects', '-work-demo');

    writeJsonl(path.join(projDir, 'session-1.jsonl'), [
      // Line 1 has no cwd
      { type: 'file-history-snapshot', timestamp: '2026-12-02T09:00:00Z' },
      // Streaming chunk 1 (partial output)
      {
        type: 'assistant',
        cwd: '/work/demo',
        requestId: 'req-1',
        timestamp: '2026-12-02T09:01:00Z',
        message: {
          id: 'msg-1',
          role: 'assistant',
          model: 'claude-sonnet-5',
          usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50 },
        },
      },
      // Streaming chunk 2 (final higher tokens) + advisor_message iteration
      {
        type: 'assistant',
        cwd: '/work/demo',
        requestId: 'req-1',
        timestamp: '2026-12-02T09:01:02Z',
        message: {
          id: 'msg-1',
          role: 'assistant',
          model: 'claude-sonnet-5',
          usage: {
            input_tokens: 100,
            output_tokens: 80,
            cache_read_input_tokens: 50,
            cache_creation_input_tokens: 20,
            cache_creation: { ephemeral_5m_input_tokens: 15, ephemeral_1h_input_tokens: 5 },
            iterations: [
              { type: 'message', input_tokens: 100, output_tokens: 80 },
              { type: 'advisor_message', model: 'claude-haiku-5', input_tokens: 40, output_tokens: 15 },
            ],
          },
        },
      },
      // Auto-compact zeroed top-level cache_creation_input_tokens must NOT fall back to split
      {
        type: 'assistant',
        cwd: '/work/demo',
        timestamp: '2026-12-02T09:02:00Z',
        message: {
          id: 'msg-compact',
          role: 'assistant',
          model: 'claude-sonnet-5',
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            cache_creation_input_tokens: 0,
            cache_creation: { ephemeral_5m_input_tokens: 999, ephemeral_1h_input_tokens: 999 },
          },
        },
      },
      // Synthetic model must be filtered
      {
        type: 'assistant',
        cwd: '/work/demo',
        timestamp: '2026-12-02T09:03:00Z',
        message: {
          id: 'msg-syn',
          role: 'assistant',
          model: '<synthetic>',
          usage: { input_tokens: 100, output_tokens: 100 },
        },
      },
    ]);

    // Subagent file with no cwd inherits project name from dir
    writeJsonl(path.join(projDir, 'session-1', 'subagents', 'agent-1.jsonl'), [
      {
        type: 'assistant',
        timestamp: '2026-12-02T09:04:00Z',
        message: {
          id: 'msg-sub',
          role: 'assistant',
          model: 'claude-sonnet-5',
          usage: {
            input_tokens: 60,
            output_tokens: 20,
            cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 30 },
          },
        },
      },
    ]);

    await withEnv({ CLAUDE_CONFIG_DIR: cfgDir }, async () => {
      assert.equal(claude.isAvailable(), true);
      const { messages, totals } = await claude.readSessions();
      assert.equal(messages.length, 4); // msg-1, advisor, msg-compact, msg-sub
      assert.equal(totals.messageCount, 4);
      assert.equal(totals.inputTokens, 210);
      assert.equal(totals.outputTokens, 120);
      assert.equal(totals.cacheWriteTokens, 60); // 20 + 0 + 40 (not 1998!)
      assert.equal(totals.cacheReadTokens, 50);

      const sub = messages.find((m) => m.inputTokens === 60);
      assert.ok(sub);
      assert.equal(sub.project, 'demo');
      assert.equal(sub.cacheWriteTokens, 40);

      const adv = messages.find((m) => m.model === 'claude-haiku-5');
      assert.ok(adv);
      assert.equal(adv.inputTokens, 40);

      const proj = await claude.getProjects();
      assert.deepEqual(proj.projects, ['demo']);
      assert.equal(proj.messageCount.demo, 4);
    });
  });
});
