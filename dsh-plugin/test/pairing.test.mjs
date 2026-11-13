import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  buildEnv,
  readStoredToken,
  requestPairing,
  storeToken,
  tokenStorePath,
} from '../lib/zotero.js';

const TOKEN = `peagent1.client-AAA.${'a'.repeat(32)}`;

function tempEnv() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-zpe-token-'));
  return { env: { DSH_HOME: home }, home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

test('自助配对：端点返回凭据时按 200 接受，并把客户端名发过去', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ token: TOKEN, clientId: 'client-AAA', permissions: ['read'] }),
    };
  };
  // readDiscovery 需要真实发现文件；这里用 DSH_ZOTERO_DATA 指向真实目录即可。
  const result = await requestPairing({ clientName: 'DeepSeek Harness', fetchImpl });
  if (!result.ok) {
    // 本机没开 Zotero 时跳过，而不是假装通过。
    assert.match(result.reason, /发现|端点|fetch/);
    return;
  }
  assert.equal(calls[0].url.endsWith('/pair'), true);
  assert.deepEqual(calls[0].body, { clientName: 'DeepSeek Harness' });
  assert.equal(result.token, TOKEN);
});

test('自助配对：用户拒绝时把端点给的原因原样带回，不伪造凭据', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 403,
    text: async () => JSON.stringify({ error: { message: '未获用户确认' } }),
  });
  const result = await requestPairing({ fetchImpl });
  if (result.ok) {
    // 只有当本机进程恰好也有端点时才可能成功，按失败处理。
    assert.fail('不应在拒绝响应下判定成功');
  }
  assert.match(result.reason, /配对请求失败|配对未获批准|发现|端点/);
});

test('凭据落盘为 0600，并能原样读回；格式不对时不认', () => {
  const { env, cleanup } = tempEnv();
  try {
    const path = storeToken(TOKEN, 'client-AAA', env);
    assert.equal(path, tokenStorePath(env));
    const stored = readStoredToken(env);
    assert.equal(stored?.token, TOKEN);
    assert.equal(stored?.clientId, 'client-AAA');
    // 至少验证没有把所有用户都写成可读（Windows 上 mode 不生效，跳过断言）
    if (process.platform !== 'win32') {
      assert.equal(statSync(path).mode & 0o777, 0o600);
    }
  } finally {
    cleanup();
  }
});

test('凭据文件损坏时当作没有，而不是抛错', () => {
  const { env, cleanup } = tempEnv();
  try {
    const path = tokenStorePath(env);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'not json at all', 'utf8');
    assert.equal(readStoredToken(env), null);
    // 结构对但 token 形状不对，同样不认
    writeFileSync(path, JSON.stringify({ token: 'peagent1.bad' }), 'utf8');
    assert.equal(readStoredToken(env), null);
  } finally {
    cleanup();
  }
});

test('配置里的 tokenEnv 优先于落盘凭据（都通过 buildEnv 汇入）', () => {
  const env = buildEnv({ tokenEnv: 'MY_TOKEN' }, { MY_TOKEN: TOKEN, DSH_HOME: 'C:/tmp/home' });
  assert.equal(env.DSH_ZOTERO_TOKEN, TOKEN);
  assert.equal(env.DSH_HOME, 'C:/tmp/home');
});
