import { describe, expect, it } from 'vitest';
import type { CustomModel } from '../proxy';
import { catalogModelSlug, expandEffortChoices, localModelSlug } from '../proxy/modelCatalog';
import { resolveConfiguredSubagentModel, resolveSwarmWorkerModel } from '../proxy/subagentModels';

const model = (name: string, enabled = true): CustomModel => ({
  name,
  enabled,
  displayName: 'Same visible label',
  description: '',
  provider: 'openai',
  apiUrl: 'http://127.0.0.1:1/v1',
  apiKey: '',
  externalModelName: 'shared-upstream',
});

describe('configured subagent model selection', () => {
  it('routes literal IDs, provider-qualified IDs and supported effort choices without crossing providers', () => {
    const source = (name: string, provider: string, externalModelName: string): CustomModel => ({
      ...model('models/' + name),
      provider,
      externalModelName,
      reasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'high', 'ultra'],
    });
    const models = expandEffortChoices([
      source('relay-a', 'custom', 'anthropic/shared'),
      source('relay-b', 'custom', 'google-antigravity/shared'),
      source('relay-gpt', 'custom', 'gpt-sample'),
      source('router', 'openrouter', 'author/shared'),
      { ...model('models/off', false), externalModelName: 'disabled-model' },
      { ...model('models/literal'), externalModelName: 'author/model@high' },
    ]);
    const picker = (name: string) => 'picker:' + name;
    for (const [selector, name] of [
      ['anthropic/shared', 'relay-a'],
      ['google-antigravity/shared@low', 'relay-b'],
      ['anthropic/shared@ultra', 'relay-a@ultra'],
      ['google-antigravity/shared@high', 'relay-b@high'],
      ['openrouter/author/shared@high', 'router@high'],
      ['gpt-sample', 'relay-gpt'],
      ['gpt-sample@high', 'relay-gpt@high'],
      ['author/model@high', 'literal'],
    ]) {
      expect(resolveConfiguredSubagentModel(models, selector)?.name).toBe('models/' + name);
      expect(resolveSwarmWorkerModel(models, selector, picker)).toBe('picker:models/' + name);
    }
    for (const selector of ['other/shared', 'anthropic/typo', 'anthropic/shared@medium', 'shared', 'disabled-model'])
      expect(resolveConfiguredSubagentModel(models, selector)).toBeUndefined();
    expect(resolveSwarmWorkerModel(models, 'MODEL_NATIVE', picker)).toBeUndefined();
    expect(() => resolveSwarmWorkerModel(models, 'disabled-model', picker)).toThrow();
    expect(() => resolveSwarmWorkerModel(models, 'anthropic/shared@medium', picker)).toThrow();
    expect(() => resolveSwarmWorkerModel(models, 'anthropic/shared', () => undefined)).toThrow('no native picker');
    const overlapping = [...models, { ...model('models/another'), externalModelName: 'anthropic/shared' }];
    expect(resolveConfiguredSubagentModel(overlapping, 'anthropic/shared')).toBeUndefined();
    expect(() => resolveSwarmWorkerModel(overlapping, 'anthropic/shared', picker)).toThrow();
  });

  it('keeps effort variants distinct despite identical display and external names', () => {
    const models = [model('models/medium'), model('models/high')];
    for (const entry of models) {
      expect(resolveConfiguredSubagentModel(models, entry.name)).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, localModelSlug(entry))).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, `models/${catalogModelSlug(entry, models)}`)).toBe(entry);
    }
    expect(resolveConfiguredSubagentModel(models, 'Same visible label')).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, 'custom-shared-upstream')).toBeUndefined();
  });

  it('does not let a looser name match make a unique catalog alias ambiguous', () => {
    const qwen = { ...model('models/qwen'), displayName: 'Qwen coder', externalModelName: 'qwen3-coder' };
    const local = { ...model('models/local'), displayName: 'Local', externalModelName: 'coder' };
    const models = [qwen, local];
    expect(resolveConfiguredSubagentModel(models, 'custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'models/custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'coder')).toBe(local);
  });

  it('falls back to display or upstream names, then to the last path segment', () => {
    const omni = {
      ...model('models/custom/openrouter/omni-intelligent'),
      displayName: 'Omni',
      externalModelName: 'openrouter/omni-intelligent',
    };
    const other = { ...model('models/other'), displayName: 'Other', externalModelName: 'other-model' };
    const models = [omni, other];
    expect(resolveConfiguredSubagentModel(models, 'Omni')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'openrouter/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'models/custom/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'intelligent')).toBeUndefined();
  });

  it('rejects disabled entries and gives exact saved names priority over another entry alias', () => {
    const first = model('models/first');
    const disabled = model(`models/${localModelSlug(first)}`, false);
    const models = [first, disabled];
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, localModelSlug(disabled))).toBeUndefined();
    disabled.enabled = true;
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBe(disabled);
  });
});
