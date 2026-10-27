import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aiCredentialId, createAiCredentialManager } from '../../src/app/ai-credential.js';
import type { CredentialStore } from '../../src/app/adapters/credentials.js';

function memoryStore(): { store: CredentialStore; saved: Map<string, string> } {
  const saved = new Map<string, string>();
  const store: CredentialStore = {
    backend: 'file',
    async resolve(id) {
      return saved.get(id) ?? null;
    },
    async store(id, secret) {
      saved.set(id, secret);
    },
    async remove(id) {
      saved.delete(id);
    },
    async list() {
      return [...saved.keys()];
    },
  };
  return { store, saved };
}

describe('AI 密钥存取', () => {
  it('一个服务商一个凭据槽，非法 id 归到 custom', () => {
    assert.equal(aiCredentialId('openai'), 'pe-ai.openai');
    assert.equal(aiCredentialId('OpenCode-Go'), 'pe-ai.opencode-go');
    assert.equal(aiCredentialId('a b/c'), 'pe-ai.custom');
    assert.equal(aiCredentialId(''), 'pe-ai.custom');
  });

  it('保存后只返回引用，密钥本体留在凭据库', async () => {
    const { store, saved } = memoryStore();
    const manager = createAiCredentialManager(store);
    const ref = await manager.save('openai', '  sk-test-key  ');
    assert.equal(ref, 'pe-ai.openai');
    assert.equal(saved.get('pe-ai.openai'), 'sk-test-key', '入库前去掉首尾空白');
    assert.equal(await manager.check('openai'), 'pe-ai.openai');
    assert.equal(await manager.check('deepseek'), null);
  });

  it('空密钥拒绝保存，清除后 check 返回 null', async () => {
    const { store } = memoryStore();
    const manager = createAiCredentialManager(store);
    await assert.rejects(() => manager.save('openai', '   '), /API Key 不能为空/);
    await manager.save('deepseek', 'sk-deepseek');
    await manager.clear('deepseek');
    assert.equal(await manager.check('deepseek'), null);
  });

  it('masked 显示圆点和末四位，极短密钥完全遮蔽', async () => {
    const { store } = memoryStore();
    const manager = createAiCredentialManager(store);
    assert.equal(await manager.masked('openai'), null);

    await manager.save('openai', 'sk-proj-abcdefghijklmnop-4f2a');
    const masked = await manager.masked('openai');
    assert.equal(masked, '••••••••4f2a');
    assert.equal(masked?.includes('abcdefghijklmnop'), false, '中间内容不得出现');

    // 短密钥也不能露出大半：只有末两位可见。
    await manager.save('deepseek', 'short-key-1');
    assert.equal(await manager.masked('deepseek'), '••••••••ey-1');
    await manager.save('deepseek', 'abcd');
    assert.equal(await manager.masked('deepseek'), '••••••••');
  });
});
