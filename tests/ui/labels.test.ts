import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MENU_CONTRIBUTIONS,
  TOOLS_MENU_CONTRIBUTIONS,
  WINDOW_DESCRIPTORS,
  menuItemsFor,
} from '../../src/ui/contributions.js';

/**
 * 三个主入口的名称由用户指定，不允许随手改：
 * 条目信息补全 / AI总结 / 推荐相关文献。
 * 名称一改，用户找功能的成本就回来了，所以用测试钉住。
 */
describe('主入口名称', () => {
  it('三个入口按固定顺序使用指定名称', () => {
    assert.deepEqual(
      MENU_CONTRIBUTIONS.map((item) => item.label),
      ['条目信息补全', 'AI总结', '推荐相关文献'],
    );
  });

  it('文献右键与收藏夹右键都提供这三个入口', () => {
    assert.deepEqual(
      menuItemsFor('item').map((item) => item.label),
      ['条目信息补全', 'AI总结', '推荐相关文献'],
    );
    assert.deepEqual(
      menuItemsFor('collection').map((item) => item.label),
      ['条目信息补全', 'AI总结', '推荐相关文献'],
    );
  });

  it('窗口标题与菜单名称一致，避免同一功能出现两套叫法', () => {
    assert.equal(WINDOW_DESCRIPTORS.scan.title, '条目信息补全');
    assert.equal(WINDOW_DESCRIPTORS.ai.title, 'AI总结');
    assert.equal(WINDOW_DESCRIPTORS.recommend.title, '推荐相关文献');
  });

  it('菜单项不依赖省略号表达“会打开窗口”', () => {
    for (const item of MENU_CONTRIBUTIONS) {
      assert.equal(item.label.endsWith('…'), false, `${item.label} 不应带省略号`);
    }
    for (const item of TOOLS_MENU_CONTRIBUTIONS) {
      assert.equal(item.label.endsWith('…'), false, `${item.label} 不应带省略号`);
    }
  });
});
