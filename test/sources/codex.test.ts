import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as codex from '../../dist/sources/codex';
import { createTempRoot, removeTempRoot, withEnv } from '../helpers/env';
import { writeJsonl } from '../helpers/fs';

let tmpRoot = '';

before(() => {
  tmpRoot = createTempRoot('model-usage-codex-');
});

after(() => {
  removeTempRoot(tmpRoot);
});

describe('codex source', () => {
  it('supports CODEX_HOME, archived_sessions, zst, first token_count, dup skip, cache subtraction, reasoning non-double-count, total-only, fork dedup, external-import skip, and token_usage_record', async () => {
    const codexHome = path.join(tmpRoot, 'codex-home');

    // Main session rollout
    writeJsonl(path.join(codexHome, 'sessions', '2026', '12', '01', 'rollout-main.jsonl'), [
      {
        type: 'session_meta',
        timestamp: '2026-12-01T08:00:00Z',
        payload: {
          id: 'sess-main',
          cwd: '/repos/codex-app',
          base_instructions: { provenance: { type: 'model', model: 'gpt-5.3-codex' } },
        },
      },
      // First token_count MUST NOT be skipped; cached & cache_write subtracted from input; reasoning not added to output
      {
        type: 'event_msg',
        timestamp: '2026-12-01T08:01:00Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 600,
              cache_write_input_tokens: 100,
              output_tokens: 200,
              reasoning_output_tokens: 80,
              total_tokens: 1200,
            },
          },
        },
      },
      // Duplicate token_count (must be skipped)
      {
        type: 'event_msg',
        timestamp: '2026-12-01T08:01:01Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 600,
              cache_write_input_tokens: 100,
              output_tokens: 200,
              reasoning_output_tokens: 80,
              total_tokens: 1200,
            },
          },
        },
      },
      // Total-only sample delta: 500 tokens carried as inputTokens
      {
        type: 'event_msg',
        timestamp: '2026-12-01T08:02:00Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 600,
              cache_write_input_tokens: 100,
              output_tokens: 200,
              reasoning_output_tokens: 80,
              total_tokens: 1700,
            },
          },
        },
      },
      // Remote compaction token_usage_record (no following token_count)
      {
        type: 'token_usage_record',
        timestamp: '2026-12-01T08:03:00Z',
        payload: {
          response_id: 'comp-resp-1',
          model: 'gpt-5.3-codex',
          usage: {
            input_tokens: 300,
            cached_input_tokens: 100,
            output_tokens: 50,
            reasoning_output_tokens: 20,
            total_tokens: 350,
          },
        },
      },
    ]);

    // Archived forked rollout replaying sess-main event 1 + one new turn
    const forkLines = [
      {
        type: 'session_meta',
        timestamp: '2026-12-01T09:00:00Z',
        payload: {
          id: 'sess-fork',
          forked_from_id: 'sess-main',
          cwd: '/repos/codex-app',
          base_instructions: { provenance: { model: 'gpt-5.3-codex' } },
        },
      },
      {
        type: 'event_msg',
        timestamp: '2026-12-01T08:01:00Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 600,
              cache_write_input_tokens: 100,
              output_tokens: 200,
              reasoning_output_tokens: 80,
              total_tokens: 1200,
            },
          },
        },
      },
      {
        type: 'event_msg',
        timestamp: '2026-12-01T09:05:00Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1200,
              cached_input_tokens: 600,
              cache_write_input_tokens: 100,
              output_tokens: 240,
              reasoning_output_tokens: 80,
              total_tokens: 1440,
            },
          },
        },
      },
    ];
    writeJsonl(path.join(codexHome, 'archived_sessions', 'rollout-fork.jsonl'), forkLines);

    // Optional .jsonl.zst archived rollout if Node supports zstd
    const zstdApi = zlib as {
      zstdCompressSync?: (buf: Buffer) => Buffer;
      zstdDecompressSync?: (buf: Buffer) => Buffer;
    };
    let expectZst = false;
    if (
      typeof zstdApi.zstdCompressSync === 'function' &&
      typeof zstdApi.zstdDecompressSync === 'function'
    ) {
      expectZst = true;
      const zstPayload =
        [
          JSON.stringify({ type: 'session_meta', payload: { id: 'sess-zst', cwd: '/repos/zst-app' } }),
          JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-sol' } }),
          JSON.stringify({
            type: 'event_msg',
            timestamp: '2026-12-01T10:00:00Z',
            payload: {
              type: 'token_count',
              info: { total_token_usage: { input_tokens: 150, output_tokens: 25, total_tokens: 175 } },
            },
          }),
        ].join('\n') + '\n';
      const zstPath = path.join(codexHome, 'archived_sessions', 'rollout-old.jsonl.zst');
      fs.mkdirSync(path.dirname(zstPath), { recursive: true });
      fs.writeFileSync(zstPath, zstdApi.zstdCompressSync(Buffer.from(zstPayload, 'utf8')));
    }

    // External imported rollout (must be completely skipped)
    writeJsonl(path.join(codexHome, 'sessions', '2026', '12', '02', 'rollout-imported.jsonl'), [
      { type: 'session_meta', payload: { id: 'sess-imp', cwd: '/repos/imported-app' } },
      { type: 'turn_context', payload: { turn_id: 'external-import-turn-1', model: 'claude-sonnet-5' } },
      {
        type: 'event_msg',
        timestamp: '2026-12-02T01:00:00Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 9999, output_tokens: 999, total_tokens: 10998 } },
        },
      },
    ]);

    await withEnv({ CODEX_HOME: codexHome }, async () => {
      assert.equal(codex.isAvailable(), true);
      const { messages, totals } = await codex.readSessions();

      // Main: 3 msgs (first token_count, total-only, comp-resp-1) + Fork: 1 new msg + optional zst: 1 msg
      const expectedCount = expectZst ? 5 : 4;
      assert.equal(messages.length, expectedCount);
      assert.equal(totals.messageCount, expectedCount);

      assert.ok(!messages.some((m) => m.project === 'imported-app'), 'external import must be skipped');

      const first = messages.find((m) => m.timestamp === '2026-12-01T08:01:00.000Z');
      assert.ok(first);
      assert.equal(first.project, 'codex-app');
      assert.equal(first.model, 'gpt-5.3-codex');
      assert.equal(first.inputTokens, 300); // 1000 - 600 - 100
      assert.equal(first.cacheReadTokens, 600);
      assert.equal(first.cacheWriteTokens, 100);
      assert.equal(first.outputTokens, 200); // not 280!

      const totalOnly = messages.find((m) => m.timestamp === '2026-12-01T08:02:00.000Z');
      assert.ok(totalOnly);
      assert.equal(totalOnly.inputTokens, 500);

      const comp = messages.find((m) => m.timestamp === '2026-12-01T08:03:00.000Z');
      assert.ok(comp);
      assert.equal(comp.inputTokens, 200); // 300 - 100
      assert.equal(comp.cacheReadTokens, 100);
      assert.equal(comp.outputTokens, 50);

      if (expectZst) {
        const z = messages.find((m) => m.project === 'zst-app');
        assert.ok(z);
        assert.equal(z.model, 'gpt-6-sol');
        assert.equal(z.inputTokens, 150);
      }
    });
  });
});
