import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { discoverSources } from '../../dist/sources';

describe('discoverSources', () => {
  it('auto-discovers all 6 single-file and directory-based sources deterministically with no duplicates', () => {
    const names = discoverSources().map((s) => s.name);
    assert.deepEqual(names, [
      'antigravity',
      'claude',
      'codex',
      'grok',
      'opencode',
      'pi',
    ]);
    assert.equal(new Set(names).size, names.length);
  });
});
