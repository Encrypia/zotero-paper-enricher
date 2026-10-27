import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createItemTreeColumns } from '../../src/app/item-tree-columns.js';
import type { RuntimeMainWindow, RuntimeZotero } from '../../src/app/runtime.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createNullLogger } from '../../src/contracts/logging.js';

/** 极简 XUL 元素，只实现列选择器装饰用到的那几个方法。 */
class El {
  readonly children: El[] = [];
  parentNode: El | null = null;
  readonly attributes = new Map<string, string>();
  style: Record<string, string> = {};

  constructor(readonly tag: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  appendChild(child: El): El {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child: El, reference: El | null): El {
    child.remove();
    child.parentNode = this;
    const index = reference ? this.children.indexOf(reference) : -1;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }
  remove(): void {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  addEventListener(): void {}
  removeEventListener(): void {}

  private matches(selector: string): boolean {
    const withId = /^(\w+)#([\w-]+)$/.exec(selector);
    if (withId) return this.tag === withId[1] && this.getAttribute('id') === withId[2];
    const withAttr = /^(\w+)\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (withAttr) {
      if (this.tag !== withAttr[1]) return false;
      const value = this.getAttribute(withAttr[2] as string);
      return withAttr[3] === undefined ? value !== null : value === withAttr[3];
    }
    return this.tag === selector;
  }

  querySelectorAll(selector: string): El[] {
    const found: El[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) found.push(child);
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

const PLUGIN_ID = 'paper-enricher@local.research';

/** 造一棵和 Zotero 一致的结构：menu#column-picker-submenu > menupopup > [menuitem…, 更多列 menu]。 */
function buildPicker(ourIndexes: number[], otherIndexes: number[]) {
  const doc = new El('document');
  const menu = doc.appendChild(new El('menu'));
  menu.setAttribute('id', 'column-picker-submenu');
  const popup = menu.appendChild(new El('menupopup'));

  for (const index of otherIndexes) {
    const item = popup.appendChild(new El('menuitem'));
    item.setAttribute('colindex', String(index));
    item.setAttribute('type', 'checkbox');
    item.setAttribute('label', `内置列 ${index}`);
  }
  // Zotero 会把 columnPickerSubMenu 的列移进「更多列」。
  const more = popup.appendChild(new El('menu'));
  more.setAttribute('anonid', 'zotero-column-picker-more-menu');
  more.setAttribute('label', '更多列');
  const morePopup = more.appendChild(new El('menupopup'));
  for (const index of ourIndexes) {
    const item = morePopup.appendChild(new El('menuitem'));
    item.setAttribute('colindex', String(index));
    item.setAttribute('type', 'checkbox');
    item.setAttribute('label', `插件列 ${index}`);
  }
  return { doc, popup, more };
}

function setup(options: { ourIndexes?: number[]; contextOnly?: boolean } = {}) {
  // Zotero 里 menuitem 的 colindex 就是 getColumns() 数组下标，测试数据必须一致。
  const ourIndexes = options.ourIndexes ?? [3, 4, 5];
  const { doc, popup, more } = buildPicker(ourIndexes, [0, 1, 2]);
  if (options.contextOnly) {
    popup.remove();
    doc.children[0]?.remove();
    popup.setAttribute('id', 'zotero-column-picker');
    doc.appendChild(popup);
  }
  const columns = [
    { dataKey: 'title', pluginID: undefined },
    { dataKey: 'date', pluginID: undefined },
    { dataKey: 'year', pluginID: undefined },
    ...ourIndexes.map((index) => ({ dataKey: `pe-${index}`, pluginID: PLUGIN_ID })),
  ];

  const documentStub = Object.assign(doc, {
    createXULElement: (tag: string) => new El(tag),
    getElementById: (id: string) => doc.querySelectorAll(`menupopup#${id}`)[0] ?? doc.querySelectorAll(`menu#${id}`)[0] ?? null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });

  const windowStub = {
    document: documentStub,
    ZoteroPane: { itemsView: { getColumns: () => columns } },
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    // 不提供 MutationObserver：只验证首轮装饰效果。
  } as unknown as RuntimeMainWindow;

  const zotero = {} as RuntimeZotero;
  const handle = createItemTreeColumns({
    zotero,
    services: createMockServices().services,
    logger: createNullLogger(),
    pluginID: PLUGIN_ID,
    createContext: (jobId) => createMockJobContext({ jobId }),
  });
  return { handle, window: windowStub, popup, more };
}

describe('列选择器分组', () => {
  it('右键表头的动态列列表也显示同级分组，保留复选状态且不搬走移动列命令', () => {
    const { handle, window, popup, more } = setup({ contextOnly: true });
    const original = more.querySelector('menupopup')!.children[0]!;
    original.setAttribute('checked', 'true');
    const moveItem = popup.appendChild(new El('menuitem'));
    moveItem.setAttribute('colindex', '3');
    const detach = handle.attachWindow(window);
    const menu = popup.querySelectorAll('menu').find(el => el.getAttribute('anonid') === 'pe-column-picker-menu');
    assert.ok(menu);
    assert.equal(menu.parentNode, more.parentNode);
    assert.equal(menu.querySelector('menupopup')!.children[0], original);
    assert.equal(original.getAttribute('checked'), 'true');
    assert.equal(moveItem.parentNode, popup);
    assert.equal(more.querySelector('menupopup')!.children.length, 0);
    detach();
  });

  it('把本插件的列收进「列（Paper Enricher）」，并排在「更多列」前', () => {
    const { handle, window, popup, more } = setup();
    const detach = handle.attachWindow(window);

    const ourMenu = popup
      .querySelectorAll('menu')
      .find((menu) => menu.getAttribute('anonid') === 'pe-column-picker-menu');
    assert.ok(ourMenu, '应创建列（Paper Enricher）子菜单');
    assert.equal(ourMenu.getAttribute('label'), '列（Paper Enricher）');
    assert.match(ourMenu.getAttribute('style') ?? '', /list-style-image/);

    const submenu = ourMenu.querySelector('menupopup');
    assert.ok(submenu);
    assert.equal(submenu.children.length, 3, '三个插件列都应搬进来');

    const order = popup.children.map((child) => child.getAttribute('anonid') ?? child.getAttribute('label'));
    assert.ok(order.indexOf('pe-column-picker-menu') < order.indexOf('zotero-column-picker-more-menu'));
    const topLevelItems = popup.children.filter((child) => child.tag === 'menuitem');
    assert.equal(topLevelItems.length, 3, '顶层只剩内置列');
    assert.ok(more.querySelector('menupopup'));

    detach();
  });

  it('重复装饰不会叠加第二个子菜单', () => {
    const { handle, window, popup } = setup();
    const detach = handle.attachWindow(window);
    // 模拟 Zotero 重建后再装饰一次。
    popup.querySelectorAll('menu').forEach((menu) => {
      if (menu.getAttribute('anonid') !== 'pe-column-picker-menu') return;
    });
    handle.attachWindow(window);
    const menus = popup
      .querySelectorAll('menu')
      .filter((menu) => menu.getAttribute('anonid') === 'pe-column-picker-menu');
    assert.equal(menus.length, 1);
    detach();
  });
});
