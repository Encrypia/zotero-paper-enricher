import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SERVICE_NAMES } from '../../src/contracts/index.js';
import {
  ModuleLifecycleError,
  ModuleRegistrationError,
  ServiceRegistrationError,
  createModuleRegistry,
  createServiceContainer,
  type ModuleDefinition,
} from '../../src/core/index.js';
import { createPaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero } from './helpers/fake-runtime.js';

const repoRoot = path.resolve(process.cwd());

function buildApp(inMemory = true) {
  const zotero = createFakeZotero();
  const app = createPaperEnricherApp({ zotero, inMemory });
  return { zotero, app };
}

test('装配：12 个服务全部注册且容器已冻结', async (t) => {
  const { app } = buildApp();
  t.after(async () => {
    await app.stop();
  });

  assert.equal(app.container.names().length, SERVICE_NAMES.length);
  assert.deepEqual(app.container.missing(), []);
  assert.deepEqual([...app.container.names()].sort(), [...SERVICE_NAMES].sort());
  assert.equal(app.container.frozen, true);

  for (const name of SERVICE_NAMES) {
    assert.ok(app.container.has(name), `缺少服务 ${name}`);
    assert.equal(typeof app.services[name], 'object');
  }
  assert.equal(typeof app.services.identity.resolve, 'function');
  assert.equal(typeof app.services.storage.writeAbstract, 'function');
  assert.equal(typeof app.services.settings.readModule, 'function');
  assert.equal(typeof app.services.abstract.findAbstract, 'function');
  assert.equal(typeof app.services.affiliation.findAffiliation, 'function');
  assert.equal(typeof app.services.fulltext.findFulltext, 'function');
  assert.equal(typeof app.services.citations.fetchEdges, 'function');
  assert.equal(typeof app.services.metrics.lookupJournal, 'function');
  assert.equal(typeof app.services.ai.generateStructured, 'function');
  assert.equal(typeof app.services.notes.buildNote, 'function');
  assert.equal(typeof app.services.keywords.buildIndex, 'function');
  assert.equal(typeof app.services.recommendations.recommend, 'function');
});

test('装配：可选能力按契约注入（collections / metrics / recommendationState）', async (t) => {
  const { app } = buildApp();
  t.after(async () => {
    await app.stop();
  });
  assert.equal(typeof app.services.storage.collections?.listCollectionItems, 'function');
  assert.equal(typeof app.services.storage.metrics?.readMetrics, 'function');
  assert.equal(typeof app.services.storage.recommendationState?.readState, 'function');
  // 02 自带的能力仍然保留。
  assert.equal(typeof app.services.storage.extra?.writeExtraLine, 'function');
  assert.equal(typeof app.services.storage.keywords?.writeItemIndex, 'function');
  assert.equal(typeof app.services.storage.affiliations?.readAffiliation, 'function');
  assert.equal(typeof app.services.storage.affiliations?.writeAffiliation, 'function');
  // 附件写入未实现：必须显式缺省，调用方降级。
  assert.equal(app.services.storage.attachments, undefined);
});

test('模块顺序：provides/requires 拓扑排序，ui 最后启动', async () => {
  const { app } = buildApp();
  await app.start();
  const order = app.state().started;
  await app.stop();

  const indexOf = (id: string): number => order.indexOf(id);
  assert.ok(indexOf('storage') < indexOf('notes'), 'storage 必须先于 notes');
  assert.ok(indexOf('settings') < indexOf('abstract'), 'settings 必须先于 abstract');
  assert.ok(indexOf('ai') < indexOf('notes'), 'ai 必须先于 notes');
  assert.ok(indexOf('citations') < indexOf('recommendations'), 'citations 必须先于 recommendations');
  assert.ok(indexOf('keywords') < indexOf('recommendations'), 'keywords 必须先于 recommendations');
  assert.ok(indexOf('agent') > indexOf('abstract'), 'agent 依赖摘要服务，必须后启动');
  assert.ok(indexOf('agent') > indexOf('fulltext'), 'agent 依赖全文服务，必须后启动');
  assert.ok(indexOf('agent') < indexOf('ui'), 'agent 的菜单项必须在 ui 装配前就绪');
  assert.equal(order.at(-1), 'ui', 'ui 应最后启动');
  assert.equal(order.length, 12);
});

test('模块生命周期：start/stop 均广播事件且逆序停止', async () => {
  const { app } = buildApp();
  const started: string[] = [];
  const stopped: string[] = [];
  app.events.on('module:started', ({ moduleId }) => started.push(moduleId));
  app.events.on('module:stopped', ({ moduleId }) => stopped.push(moduleId));

  await app.start();
  assert.equal(started.length, 12);
  await app.stop();
  assert.equal(stopped.length, 12);
  assert.deepEqual(stopped, [...started].reverse(), '停止顺序应为启动的逆序');
  assert.deepEqual(app.state().started, []);
});

test('循环依赖：order() 抛 ModuleLifecycleError', () => {
  const registry = createModuleRegistry();
  const a: ModuleDefinition = {
    id: 'a',
    requires: ['storage'],
    provides: ['settings'],
    start() {},
    stop() {},
  };
  const b: ModuleDefinition = {
    id: 'b',
    requires: ['settings'],
    provides: ['storage'],
    start() {},
    stop() {},
  };
  registry.register(a);
  registry.register(b);
  assert.throws(() => registry.order(), ModuleLifecycleError);
});

test('循环依赖：真实模块集合可以排定顺序（无环）', () => {
  const { app } = buildApp();
  const order = app.registry.order();
  assert.equal(order.length, 12);
  assert.ok(order.includes('recommendations'));
});

test('启动回滚：某模块 start 抛错时已启动模块被回滚', async () => {
  const registry = createModuleRegistry();
  const stopped: string[] = [];
  const container = createServiceContainer();
  container.register('settings', { readModule: async () => null, writeModule: async () => undefined, listModules: async () => [], resetModule: async () => undefined });

  registry.register({
    id: 'first',
    requires: [],
    provides: [],
    start() {},
    stop() {
      stopped.push('first');
    },
  });
  registry.register({
    id: 'second',
    requires: ['settings'],
    provides: [],
    start() {
      throw new Error('故意失败');
    },
    stop() {
      stopped.push('second');
    },
  });

  await assert.rejects(
    () => registry.startAll({ services: container, logger: appLoggerStub }),
    ModuleLifecycleError,
  );
  assert.deepEqual(stopped, ['first']);
  assert.deepEqual(registry.state().started, []);
});

test('缺依赖服务：startAll 拒绝启动并说明缺失项', async () => {
  const registry = createModuleRegistry();
  const container = createServiceContainer();
  registry.register({
    id: 'needs-storage',
    requires: ['storage'],
    provides: [],
    start() {},
    stop() {},
  });
  await assert.rejects(
    () => registry.startAll({ services: container, logger: appLoggerStub }),
    (error: unknown) =>
      error instanceof ModuleLifecycleError && /缺少依赖服务: storage/.test(error.message),
  );
});

test('容器守卫：未知服务名、重复注册、冻结后注册都被拒绝', () => {
  const container = createServiceContainer();
  assert.throws(() => container.get('unknown' as never), ServiceRegistrationError);

  const settings = {
    readModule: async () => null,
    writeModule: async () => undefined,
    listModules: async () => [],
    resetModule: async () => undefined,
  };
  container.register('settings', settings);
  assert.throws(() => container.register('settings', settings), ServiceRegistrationError);

  container.freeze();
  assert.throws(() => container.register('identity', {} as never), ServiceRegistrationError);
  assert.equal(container.missing().length, SERVICE_NAMES.length - 1);
});

test('模块注册守卫：空 id 与重复 id 被拒绝', () => {
  const registry = createModuleRegistry();
  registry.register({ id: 'a', requires: [], start() {}, stop() {} });
  assert.throws(
    () => registry.register({ id: 'a', requires: [], start() {}, stop() {} }),
    ModuleRegistrationError,
  );
  assert.throws(
    () => registry.register({ id: '  ', requires: [], start() {}, stop() {} }),
    ModuleRegistrationError,
  );
});

test('越界导入检查：真实模块目录通过', () => {
  const result = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'check-imports.mjs')], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /导入边界检查通过/);
});

test('越界导入检查：跨模块导入被拒绝（非零退出）', () => {
  // 夹具放在仓库 work/ 下（不写系统临时目录），用完即删。
  const fixtureRoot = path.join(repoRoot, 'work', 'import-check-fixture');
  rmSync(fixtureRoot, { recursive: true, force: true });
  try {
    const moduleDir = path.join(fixtureRoot, 'src', 'modules', 'alpha');
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(
      path.join(moduleDir, 'bad.ts'),
      "import { createCitationsService } from '../../citations/index.js';\nexport const x = createCitationsService;\n",
      'utf8',
    );
    const result = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'check-imports.mjs'), '--root', fixtureRoot],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    assert.notEqual(result.status, 0, '越界导入应导致非零退出');
    assert.match(result.stderr, /跨模块\/越界导入/);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

const appLoggerStub = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return appLoggerStub;
  },
};
