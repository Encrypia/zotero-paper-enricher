import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AI_PROVIDER_PRESETS, aiProviderPreset, guessProviderId } from '../../src/ui/ai-providers.js';

describe('AI 服务商预设', () => {
  it('包含主流服务商与自定义项，且 id 唯一', () => {
    const ids = AI_PROVIDER_PRESETS.map((preset) => preset.id);
    assert.deepEqual([...new Set(ids)], ids);
    for (const id of ['openai', 'anthropic', 'deepseek', 'opencode-go', 'custom']) {
      assert.ok(ids.includes(id), `缺少预设 ${id}`);
    }
  });

  it('预设地址都是 https 且以 /v1 结尾（自定义除外），模型不写死', () => {
    for (const preset of AI_PROVIDER_PRESETS) {
      if (!preset.baseUrl) continue;
      assert.match(preset.baseUrl, /^https:\/\//, `${preset.id} 必须是 https`);
      assert.match(preset.baseUrl, /\/v1$/, `${preset.id} 应以 /v1 结尾`);
      assert.equal('model' in preset, false, `${preset.id} 不应有默认模型`);
    }
  });

  it('按已有地址反推服务商', () => {
    assert.equal(guessProviderId('https://api.openai.com/v1'), 'openai');
    assert.equal(guessProviderId('https://api.deepseek.com/v1/'), 'deepseek');
    assert.equal(guessProviderId('https://my-gateway.example.com/v1'), 'custom');
    assert.equal(guessProviderId(''), 'custom');
  });

  it('未知 id 返回 null，不抛错', () => {
    assert.equal(aiProviderPreset('nope'), null);
    assert.equal(aiProviderPreset(null), null);
    assert.equal(aiProviderPreset('opencode-go')?.baseUrl, 'https://opencode.ai/inference/go/openai/v1');
    assert.equal(guessProviderId('https://opencode.ai/zen/go/v1'), 'opencode-go');
  });
});
