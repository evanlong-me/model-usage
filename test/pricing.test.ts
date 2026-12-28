import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getModelPricing } from '../dist/pricing';
import type { ModelPricing } from '../dist/types';

describe('getModelPricing', () => {
  const samplePricing = new Map<string, ModelPricing>([
    [
      'gemini/gemini-3.8-flash',
      {
        input_cost_per_token: 1,
        output_cost_per_token: 2,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0,
      },
    ],
    [
      'gemini-3.1-pro-preview',
      {
        input_cost_per_token: 2,
        output_cost_per_token: 12,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.2,
      },
    ],
    [
      'anthropic/claude-opus-4-6',
      {
        input_cost_per_token: 5,
        output_cost_per_token: 25,
        cache_creation_input_token_cost: 6.25,
        cache_read_input_token_cost: 0.5,
      },
    ],
    [
      'anthropic/claude-sonnet-4-6',
      {
        input_cost_per_token: 3,
        output_cost_per_token: 15,
        cache_creation_input_token_cost: 3.75,
        cache_read_input_token_cost: 0.3,
      },
    ],
    [
      'xai/grok-4.5',
      {
        input_cost_per_token: 4,
        output_cost_per_token: 16,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.4,
      },
    ],
    [
      'xai/grok-4.7-fast',
      {
        input_cost_per_token: 2,
        output_cost_per_token: 8,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.2,
      },
    ],
    [
      'openai/gpt-5.3-codex',
      {
        input_cost_per_token: 2.5,
        output_cost_per_token: 10,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.25,
      },
    ],
    [
      'pro',
      {
        input_cost_per_token: 999,
        output_cost_per_token: 999,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0,
      },
    ],
    [
      'o1',
      {
        input_cost_per_token: 888,
        output_cost_per_token: 888,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0,
      },
    ],
  ]);

  it('matches 2026 model aliases and provider prefixes accurately', () => {
    assert.equal(getModelPricing('gemini-3.8-flash-high', samplePricing)?.input_cost_per_token, 1);
    assert.equal(getModelPricing('gemini-3.1-pro', samplePricing)?.input_cost_per_token, 2);
    assert.equal(getModelPricing('claude-opus-4-6-thinking', samplePricing)?.input_cost_per_token, 5);
    assert.equal(getModelPricing('grok-4.5-build', samplePricing)?.input_cost_per_token, 4);
    assert.equal(getModelPricing('grok-4.7-build-fast', samplePricing)?.input_cost_per_token, 2);
    assert.equal(getModelPricing('gpt-5.3-codex', samplePricing)?.input_cost_per_token, 2.5);
    assert.equal(
      getModelPricing('openrouter/anthropic/claude-sonnet-4-6', samplePricing)?.input_cost_per_token,
      3,
    );
  });

  it('does not let short keys hijack unrelated model names', () => {
    assert.equal(getModelPricing('my-custom-provider-model-2026', samplePricing), null);
    assert.equal(getModelPricing('custom-o1-clone-xyz', samplePricing), null);
  });
});
