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
      'gemini/gemini-4-neon',
      {
        input_cost_per_token: 3,
        output_cost_per_token: 15,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.3,
      },
    ],
    [
      'gemini/gemini-4-carbon',
      {
        input_cost_per_token: 4,
        output_cost_per_token: 20,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.4,
      },
    ],
    [
      'gemini/gemini-helium',
      {
        input_cost_per_token: 1.5,
        output_cost_per_token: 7.5,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.15,
      },
    ],
    [
      'anthropic/claude-opus-5-6',
      {
        input_cost_per_token: 4,
        output_cost_per_token: 20,
        cache_creation_input_token_cost: 5,
        cache_read_input_token_cost: 0.4,
      },
    ],
    [
      'anthropic/claude-sonnet-5-6',
      {
        input_cost_per_token: 2,
        output_cost_per_token: 10,
        cache_creation_input_token_cost: 2.5,
        cache_read_input_token_cost: 0.2,
      },
    ],
    [
      'openai/gpt-6.3-astra',
      {
        input_cost_per_token: 6,
        output_cost_per_token: 24,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.6,
      },
    ],
    [
      'openai/gpt-6.2-sol',
      {
        input_cost_per_token: 3,
        output_cost_per_token: 12,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.3,
      },
    ],
    [
      'deepseek/deepseek-v4.1-flash',
      {
        input_cost_per_token: 0.3,
        output_cost_per_token: 1.2,
        cache_creation_input_token_cost: 0,
        cache_read_input_token_cost: 0.03,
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
    assert.equal(getModelPricing('gemini-4-neon-xhigh', samplePricing)?.input_cost_per_token, 3);
    assert.equal(getModelPricing('gemini-neon-high', samplePricing)?.input_cost_per_token, 3);
    assert.equal(getModelPricing('gemini-helium-xhigh', samplePricing)?.input_cost_per_token, 1.5);
    assert.equal(getModelPricing('gemini-4-carbon-medium', samplePricing)?.input_cost_per_token, 4);
    assert.equal(getModelPricing('claude-opus-4-6-thinking', samplePricing)?.input_cost_per_token, 5);
    assert.equal(getModelPricing('claude-opus-5-6-max', samplePricing)?.input_cost_per_token, 4);
    assert.equal(getModelPricing('claude-sonnet-5-6-thinking', samplePricing)?.input_cost_per_token, 2);
    assert.equal(getModelPricing('grok-4.5-build', samplePricing)?.input_cost_per_token, 4);
    assert.equal(getModelPricing('grok-4.7-build-fast', samplePricing)?.input_cost_per_token, 2);
    assert.equal(getModelPricing('gpt-5.3-codex', samplePricing)?.input_cost_per_token, 2.5);
    assert.equal(getModelPricing('gpt-6.3-astra', samplePricing)?.input_cost_per_token, 6);
    assert.equal(getModelPricing('gpt-6.2-sol', samplePricing)?.input_cost_per_token, 3);
    assert.equal(getModelPricing('deepseek-v4.1-flash', samplePricing)?.input_cost_per_token, 0.3);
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
