import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createNullLogger } from '../../../src/contracts/logging.js';
import { createMockSettingsStore } from '../../../src/contracts/mocks/index.js';
import { createServiceContainer } from '../../../src/core/container.js';
import { createAbstractModule } from '../../../src/modules/abstract/index.js';
import { createFakeHttp, jsonResponse } from './helpers.js';

describe('模块注册', () => {
  it('声明依赖 settings 并提供 abstract / affiliation', () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const module = createAbstractModule({ http: fake.http });
    assert.equal(module.id, 'abstract');
    assert.deepEqual(module.requires, ['settings']);
    assert.deepEqual(module.provides, ['abstract', 'affiliation']);
  });

  it('start 时把两个服务注册进容器，stop 时不抛错', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const container = createServiceContainer();
    const settings = createMockSettingsStore();
    container.register('settings', settings);
    const module = createAbstractModule({
      http: fake.http,
      settings,
      container,
    });
    const context = { services: container, logger: createNullLogger() };
    await module.start(context);
    assert.equal(container.has('abstract'), true);
    assert.equal(container.has('affiliation'), true);
    assert.equal(container.get('abstract').findAbstract !== undefined, true);
    assert.equal(container.get('affiliation').saveManualAffiliation !== undefined, true);
    await module.stop(context);
  });
});
