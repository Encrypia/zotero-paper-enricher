import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkCloudStatus } from '../../src/app/adapters/cloud-webdav.js';

/**
 * 网盘状态码 → 给用户看的原因。
 *
 * 关键点：坚果云等网盘在**本月上传流量用完**时也返回 403。以前一律说成「授权失败」，
 * 用户去重新验证服务器也解决不了；现在要把服务器自己的说明带出来并点明流量/配额。
 */
function messageOf(status: number, body?: string): string {
  try {
    checkCloudStatus(status, [], body);
  } catch (error) {
    return (error as Error).message;
  }
  return '';
}

describe('网盘状态码文案', () => {
  it('403 + 流量提示：说明是流量或配额，不说授权失败', () => {
    const message = messageOf(403, '您本月的上传流量已用完，请下月再试');
    assert.match(message, /403/);
    assert.match(message, /流量/);
    assert.match(message, /上传流量已用完/, '把服务器原文带出来');
    assert.equal(/授权失败/.test(message), false, '不能误导用户去重新验证服务器');
  });

  it('403 没有正文时也点明流量与空间，而不是只说授权失败', () => {
    const message = messageOf(403);
    assert.match(message, /流量/);
    assert.match(message, /空间/);
    assert.equal(/授权失败/.test(message), false);
  });

  it('401 才是授权失败，并指引重新验证服务器', () => {
    const message = messageOf(401);
    assert.match(message, /授权失败/);
    assert.match(message, /重新验证服务器/);
  });

  it('507 说明空间已满，503 说明服务暂不可用', () => {
    assert.match(messageOf(507), /空间已满/);
    assert.match(messageOf(503), /暂时不可用/);
  });

  it('412 与 429 保持原有语义', () => {
    assert.match(messageOf(412), /另一台电脑修改/);
    assert.match(messageOf(429), /频率/);
  });

  it('正文去标签、压空白并截断，避免把整页 HTML 塞进提示', () => {
    const message = messageOf(403, `<html><body><p>上传流量
      已用完</p></body></html>`);
    assert.match(message, /上传流量 已用完/);
    assert.equal(/<|>/.test(message), false);
    const long = messageOf(500, 'x'.repeat(500));
    assert.ok(long.length < 260, `提示不应过长：${long.length}`);
    assert.match(long, /…/);
  });
});
