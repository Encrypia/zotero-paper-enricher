import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_FUTURE_TOOL_NAMES,
  AGENT_TOOL_NAMES,
} from '../../src/contracts/agent.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { createFakeEnrichment, createFakeLibrary, createHarness, libraryEntry } from './fakes.js';

describe('能力发现', () => {
  it('未接线时 ready=false，全部工具标注不可用并给出原因', async () => {
    const harness = await createHarness();
    const { client } = await harness.pair();
    const capabilities = await harness.surface.capabilities(client, harness.ctx);

    assert.equal(capabilities.ready, false);
    assert.match(capabilities.notReadyReason ?? '', /未接线/);
    assert.equal(capabilities.tools.length, AGENT_TOOL_NAMES.length + AGENT_FUTURE_TOOL_NAMES.length);
    for (const tool of capabilities.tools) {
      assert.equal(tool.available, false, `${tool.name} 不应可用`);
      assert.ok(tool.unavailableReason);
    }
  });

  it('就绪后列出已有工具，材料读取未接线时明确不可用', async () => {
    const harness = await createHarness({
      library: createFakeLibrary({ entries: [libraryEntry()] }),
      enrichment: createFakeEnrichment(),
    });
    const { client } = await harness.pair();
    const capabilities = await harness.surface.capabilities(client, harness.ctx);

    assert.equal(capabilities.ready, true);
    assert.equal(capabilities.notReadyReason, null);
    assert.match(capabilities.protocolVersion, /^\d+\.\d+\.\d+$/);
    assert.equal(capabilities.contractsVersion, CONTRACTS_VERSION);
    assert.equal(capabilities.instanceId, 'instance-test-1');
    assert.deepEqual(capabilities.permissions, ['read', 'fill_missing', 'write_collection']);

    const available = capabilities.tools.filter((tool) => tool.available).map((tool) => tool.name);
    // 未接线 content / catalog / collectionWriter 的工具必须显式不可用，其余照常可用。
    assert.deepEqual(new Set(available), new Set(AGENT_TOOL_NAMES.filter((name) =>
      ![
        'get_abstract',
        'get_text_chunks',
        'get_affiliations',
        'get_item_details',
        'list_collections',
        'get_citation_network',
        'recommend_items',
        'add_to_collection',
        'refresh_item_metadata',
      ].includes(name))));

    for (const name of AGENT_FUTURE_TOOL_NAMES) {
      const tool = capabilities.tools.find((entry) => entry.name === name);
      assert.ok(tool);
      assert.equal(tool.available, false);
      assert.match(tool.unavailableReason ?? '', /首版未实现/);
    }
    const revert = capabilities.tools.find((tool) => tool.name === 'revert_operation');
    assert.deepEqual(revert?.requiredPermissions, ['revert']);
  });

  it('补缺通道未声明字段时 start_enrichment 不可用', async () => {
    const harness = await createHarness({
      library: createFakeLibrary(),
      enrichment: createFakeEnrichment({ fields: [] }),
    });
    const { client } = await harness.pair();
    const capabilities = await harness.surface.capabilities(client, harness.ctx);
    const start = capabilities.tools.find((tool) => tool.name === 'start_enrichment');
    assert.equal(start?.available, false);
    assert.match(start?.unavailableReason ?? '', /补缺通道/);
  });

  it('就绪状态可由外部探针覆盖', async () => {
    const harness = await createHarness({
      library: createFakeLibrary(),
      enrichment: createFakeEnrichment(),
      readiness: () => ({ ready: false, reason: '数据库迁移未完成' }),
    });
    const { client } = await harness.pair();
    const capabilities = await harness.surface.capabilities(client, harness.ctx);
    assert.equal(capabilities.ready, false);
    assert.equal(capabilities.notReadyReason, '数据库迁移未完成');
  });

  it('UI 只导出描述符，不渲染界面', async () => {
    const harness = await createHarness();
    const contribution = harness.runtime.contribution;
    assert.equal(contribution.moduleId, 'agent');
    assert.ok(contribution.menuItems.every((item) => item.contexts.includes('tools')));
    const section = contribution.settingsSections[0];
    assert.ok(section);
    assert.equal(section.moduleId, 'agent');
    assert.ok(section.fields.some((field) => field.key === 'allowAuditSkip'));
    assert.ok(section.fields.some((field) => field.key === 'enabled'));
  });
});
