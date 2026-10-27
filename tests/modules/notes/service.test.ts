import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FIXTURE_TIME } from '../../../src/contracts/mocks/index.js';
import {
  NOTE_PROMPT_VERSION,
  NOTE_SCHEMA_VERSION,
  USER_EDIT_PROMPT_SUFFIX,
} from '../../../src/modules/notes/index.js';
import {
  ABSTRACT_TEXT,
  ITEM,
  abstractOnlyMaterial,
  createHarness,
  createVariantNotesStorage,
  fulltextMaterial,
  previewAndGenerate,
  rawNote,
} from './helpers.js';

describe('摘要模式与全文勾选', () => {
  it('默认只用摘要，不把全文材料发给模型，也不声称读过全文', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });

    const { preview, result } = await previewAndGenerate(harness, { material: fulltextMaterial() });

    assert.equal(preview.value?.abstractOnly, true);
    assert.equal(preview.value?.useFulltext, false);
    assert.ok(preview.value?.warnings.some((warning) => warning.includes('全文')));

    assert.equal(result.status, 'success');
    const sent = harness.ai.generated[0]?.materials ?? [];
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.kind, 'abstract');
    assert.equal(sent[0]?.text, `论文标题：${fulltextMaterial().identity.title}\n\n${ABSTRACT_TEXT}`);
    assert.ok(!JSON.stringify(harness.ai.generated[0]).includes('随机对照试验'));

    const note = result.value;
    assert.ok(note);
    assert.equal(note.abstractOnly, true);
    assert.equal(note.coverage, 'abstract_only');
    assert.ok(note.unknownFields.includes('method'));
    assert.ok(note.unknownFields.includes('limitations'));
  });

  it('使用全文必须显式勾选，并给出 token 风险提示', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({
        method: '随机对照试验，纳入 1200 名受试者，随访 12 个月。',
        keyFindings: ['准确率提升 45.2%', '纳入 1200 名受试者'],
        limitations: ['样本集中在单一中心，外部效度有限。'],
        unknownFields: [],
        evidenceRefs: ['frag-1', 'frag-2', 'frag-3'],
      }),
    });

    const preview = await harness.service.previewNote(
      { material: fulltextMaterial(), useFulltext: true },
      harness.ctx,
    );
    assert.equal(preview.status, 'success');
    assert.equal(preview.value?.abstractOnly, false);
    assert.equal(preview.value?.materials.length, 3);
    assert.ok(preview.value?.warnings.some((warning) => warning.includes('额外 token')));

    const result = await harness.service.generateNote(
      { material: fulltextMaterial(), useFulltext: true, previewId: preview.value?.previewId },
      harness.ctx,
    );

    assert.equal(result.status, 'success');
    assert.equal(result.value?.coverage, 'fulltext');
    assert.equal(result.value?.abstractOnly, false);
    assert.deepEqual(result.value?.evidenceRefs, ['frag-1', 'frag-2', 'frag-3']);
  });

  it('没有预览确认时拒绝生成', async () => {
    const harness = createHarness();

    const result = await harness.service.generateNote({ material: abstractOnlyMaterial() }, harness.ctx);

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'unsupported');
    assert.match(result.error?.message ?? '', /预览/);
    assert.equal(harness.ai.generated.length, 0);
  });

  it('预览后材料变化则确认失效', async () => {
    const harness = createHarness();
    const preview = await harness.service.previewNote({ material: abstractOnlyMaterial() }, harness.ctx);

    const result = await harness.service.generateNote(
      {
        material: abstractOnlyMaterial({ materialHash: 'c'.repeat(64) }),
        previewId: preview.value?.previewId,
      },
      harness.ctx,
    );

    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /预览确认失效/);
    assert.equal(harness.ai.generated.length, 0);
  });
});

describe('校验与拒绝', () => {
  it('虚构证据 id 被整条拒绝，且不保存半成品', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote({ evidenceRefs: ['frag-1'] }) });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'invalid_response');
    assert.match(result.error?.message ?? '', /不在输入材料中/);
    assert.equal(harness.storage.noteWrites.length, 0);
    assert.equal(harness.storage.notes.length, 0);
  });

  it('数值结论在材料中找不到对应文本时整条拒绝', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({
        keyFindings: ['准确率提升 37.5%'],
        authorClaims: [],
        evidenceRefs: ['frag-1'],
      }),
    });

    const { result } = await previewAndGenerate(harness, {
      material: fulltextMaterial(),
      useFulltext: true,
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'invalid_response');
    assert.match(result.error?.message ?? '', /37\.5%/);
    assert.equal(harness.storage.noteWrites.length, 0);
  });

  it('数值经全角/千分位归一化后可对应材料原文', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({
        keyFindings: ['准确率提升 45.2％', '纳入 1200 名受试者'],
        authorClaims: ['准确率提升 45.2％'],
        unknownFields: [],
        evidenceRefs: ['frag-1', 'frag-2'],
      }),
    });

    const { result } = await previewAndGenerate(harness, {
      material: fulltextMaterial(),
      useFulltext: true,
    });

    assert.equal(result.status, 'success');
    assert.deepEqual(result.value?.keyFindings, ['准确率提升 45.2％', '纳入 1200 名受试者']);
  });

  it('关键发现没有证据引用时拒绝', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({ evidenceRefs: [], keyFindings: ['准确率提升 45.2%'] }),
    });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /缺少证据引用/);
  });

  it('仅摘要时补写的实验细节被清空并写入 unknownFields', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({
        method: '采用双盲随机对照试验设计，覆盖多中心队列。',
        keyFindings: ['准确率提升 45.2%'],
        limitations: ['随访周期偏短。'],
        unknownFields: [],
        evidenceRefs: ['abstract'],
      }),
    });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'partial');
    assert.ok(result.value);
    assert.equal(result.value.method, null);
    assert.deepEqual(result.value.limitations, []);
    assert.ok(result.value.unknownFields.includes('method'));
    assert.ok(result.value.unknownFields.includes('limitations'));
    assert.match(result.note ?? '', /已清空/);
  });

  it('无法在材料中定位的作者论述被移除，推断不混写', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({
        authorClaims: ['准确率提升 45.2%', '作者认为该方法可以替代所有现有模型。'],
        aiInterpretation: ['方法可能适合长文本场景。'],
      }),
    });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'partial');
    assert.deepEqual(result.value?.authorClaims, ['准确率提升 45.2%']);
    assert.deepEqual(result.value?.aiInterpretation, ['方法可能适合长文本场景。']);
    assert.match(result.note ?? '', /作者论述/);
  });
});

describe('上下文与预算', () => {
  it('超出上下文上限时直接拒绝，不自动截断材料', async () => {
    const harness = createHarness({ contextLimitTokens: 500, maxOutputTokens: 400 });

    const preview = await harness.service.previewNote(
      { material: fulltextMaterial(), useFulltext: true },
      harness.ctx,
    );

    assert.equal(preview.status, 'failed');
    assert.equal(preview.error?.code, 'unsupported');
    assert.match(preview.error?.message ?? '', /上下文不足/);
    assert.equal(harness.ai.previews.length, 0);
    assert.equal(harness.ai.generated.length, 0);
  });

  it('上下文充足时全文材料完整发送', async () => {
    const harness = createHarness({ contextLimitTokens: 200_000, maxOutputTokens: 1200 });
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({ evidenceRefs: ['frag-1', 'frag-2', 'frag-3'], unknownFields: [] }),
    });

    const preview = await harness.service.previewNote(
      { material: fulltextMaterial(), useFulltext: true },
      harness.ctx,
    );
    assert.equal(preview.value?.truncated, false);
    assert.equal(preview.value?.materials.length, 3);

    const result = await harness.service.generateNote(
      { material: fulltextMaterial(), useFulltext: true, previewId: preview.value?.previewId },
      harness.ctx,
    );
    assert.equal(result.status, 'success');
    assert.equal(harness.ai.generated[0]?.materials.length, 3);
  });
});

describe('AI 未配置时的降级', () => {
  it('AI 返回 not_requested 时降级为未请求，不抛错也不写库', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'not_requested' });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /AI/);
    assert.equal(harness.storage.noteWrites.length, 0);
  });

  it('AI 未配置（unsupported/未配置）时降级为未请求', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'failed',
      code: 'unsupported',
      message: '尚未配置 AI 服务：请先保存接口地址、模型与凭据引用',
    });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'not_requested');
    assert.match(result.note ?? '', /未配置/);
    assert.equal(harness.storage.noteWrites.length, 0);
  });
});

describe('保存、隔离与溯源', () => {
  it('保存模型、提示词版本、生成时间、材料哈希、覆盖范围与 schemaVersion', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'success');
    const written = harness.storage.noteWrites[0];
    assert.ok(written);
    assert.equal(written.model, 'fake-model');
    assert.equal(written.promptVersion, NOTE_PROMPT_VERSION);
    assert.equal(written.generatedAt, FIXTURE_TIME);
    assert.equal(written.materialHash, 'a'.repeat(64));
    assert.equal(written.coverage, 'abstract_only');
    assert.equal(written.schemaVersion, NOTE_SCHEMA_VERSION);
  });

  it('简记写入与原文摘要完全隔离', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });

    await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(harness.storage.abstractWrites, 0);
    assert.equal(harness.storage.noteWrites.length, 1);
    const written = harness.storage.noteWrites[0];
    assert.ok(written);
    assert.ok(!('abstractNote' in written));
    assert.ok(!JSON.stringify(written).includes('abstractNote'));
  });

  it('条目不在库中时简记不写库，但仍返回结果并说明原因', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });
    const material = abstractOnlyMaterial({
      identity: { ...abstractOnlyMaterial().identity, item: null },
    });

    const { result } = await previewAndGenerate(harness, { material });

    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /条目不在库中/);
    assert.equal(harness.storage.noteWrites.length, 0);
  });
});

describe('用户版、锁定与重生成', () => {
  async function seedNote(harness: ReturnType<typeof createHarness>): Promise<void> {
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });
    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });
    assert.equal(result.status, 'success');
  }

  it('用户版与 AI 版分别保存，界面以用户版为准', async () => {
    const harness = createHarness();
    await seedNote(harness);

    const saved = await harness.service.saveUserEdit(ITEM, { oneLine: '用户改写的概括。' }, harness.ctx);
    assert.equal(saved.status, 'success');
    assert.equal(saved.value?.status, 'written');
    assert.equal(harness.storage.notes.length, 2);
    const userVariant = harness.storage.notes.find((note) => note.promptVersion.endsWith(USER_EDIT_PROMPT_SUFFIX));
    assert.ok(userVariant);
    assert.equal(userVariant.oneLine, '用户改写的概括。');
    assert.equal(userVariant.materialHash, 'a'.repeat(64));

    const state = await harness.service.readNoteState(ITEM, abstractOnlyMaterial(), harness.ctx);
    assert.equal(state.value?.preferred?.variant, 'user_edited');
    assert.equal(state.value?.preferred?.note.oneLine, '用户改写的概括。');
    assert.equal(state.value?.user?.editedAt, FIXTURE_TIME);
  });

  it('重新生成只更新 AI 版，不覆盖用户版', async () => {
    const harness = createHarness();
    await seedNote(harness);
    await harness.service.saveUserEdit(ITEM, { oneLine: '用户改写的概括。' }, harness.ctx);

    harness.ai.enqueue({ kind: 'value', raw: rawNote({ oneLine: 'AI 第二版概括。' }) });
    const changed = abstractOnlyMaterial({ materialHash: 'd'.repeat(64) });
    const { result } = await previewAndGenerate(harness, { material: changed, force: true });
    assert.equal(result.status, 'success');
    assert.equal(result.value?.oneLine, 'AI 第二版概括。');

    const state = await harness.service.readNoteState(ITEM, changed, harness.ctx);
    assert.equal(state.value?.user?.note.oneLine, '用户改写的概括。');
    assert.equal(state.value?.ai?.oneLine, 'AI 第二版概括。');
    assert.equal(state.value?.preferred?.variant, 'user_edited');
    assert.equal(state.value?.stale, false);
    // 用户版仍基于旧材料：单独标记，但内容未被自动改写。
    assert.equal(state.value?.userStale, true);
  });

  it('锁定后 AI 版继续更新，用户版保持不动', async () => {
    const harness = createHarness();
    await seedNote(harness);
    await harness.service.saveUserEdit(ITEM, { oneLine: '用户改写的概括。' }, harness.ctx);

    const locked = harness.service.setLock(ITEM, true, harness.ctx);
    assert.equal(locked.value?.locked, true);

    harness.ai.enqueue({ kind: 'value', raw: rawNote({ oneLine: 'AI 第三版概括。' }) });
    const changed = abstractOnlyMaterial({ materialHash: 'e'.repeat(64) });
    const { result } = await previewAndGenerate(harness, { material: changed, force: true });
    assert.equal(result.status, 'success');

    const state = await harness.service.readNoteState(ITEM, changed, harness.ctx);
    assert.equal(state.value?.locked, true);
    assert.equal(state.value?.user?.note.oneLine, '用户改写的概括。');
    assert.equal(state.value?.ai?.oneLine, 'AI 第三版概括。');
    assert.equal(state.value?.preferred?.variant, 'user_edited');
  });

  it('用户版不能引用原简记之外的证据', async () => {
    const harness = createHarness();
    await seedNote(harness);

    const saved = await harness.service.saveUserEdit(
      ITEM,
      { evidenceRefs: ['frag-9'] },
      harness.ctx,
    );

    assert.equal(saved.status, 'failed');
    assert.match(saved.error?.message ?? '', /frag-9/);
    assert.equal(harness.storage.notes.length, 1);
  });
});

describe('材料变化与复用', () => {
  it('材料哈希变化时把旧结果标记为过期但不删除', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });
    await previewAndGenerate(harness, { material: abstractOnlyMaterial() });
    const storedBefore = harness.storage.notes.length;

    const changed = abstractOnlyMaterial({ materialHash: 'f'.repeat(64) });
    const state = await harness.service.readNoteState(ITEM, changed, harness.ctx);

    assert.equal(state.value?.stale, true);
    assert.match(state.value?.staleReason ?? '', /材料哈希已变化/);
    assert.ok(state.value?.ai);
    assert.equal(harness.storage.notes.length, storedBefore);
  });

  it('材料未变化时复用已有简记，不重复消耗 AI', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });
    await previewAndGenerate(harness, { material: abstractOnlyMaterial() });
    const generatedBefore = harness.ai.generated.length;

    harness.ai.enqueue({ kind: 'value', raw: rawNote({ oneLine: '不该出现的第二版。' }) });
    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'success');
    assert.equal(result.value?.oneLine, '提出稀疏注意力方法，准确率提升 45.2%。');
    assert.match(result.note ?? '', /复用已有简记/);
    assert.equal(harness.ai.generated.length, generatedBefore);
  });

  it('用户手动勾选重生成时跳过复用判断', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });
    await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    harness.ai.enqueue({ kind: 'value', raw: rawNote({ oneLine: '手动重生成的概括。' }) });
    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial(), force: true });

    assert.equal(result.value?.oneLine, '手动重生成的概括。');
    assert.equal(harness.ai.generated.length, 2);
  });
});

describe('任务取消与失败传递', () => {
  it('取消信号已触发时不发请求', async () => {
    const harness = createHarness();
    harness.ctx.cancel();

    const preview = await harness.service.previewNote({ material: abstractOnlyMaterial() }, harness.ctx);
    const result = await harness.service.buildNote(abstractOnlyMaterial(), harness.ctx);

    assert.equal(preview.status, 'cancelled');
    assert.equal(result.status, 'cancelled');
    assert.equal(harness.ai.previews.length, 0);
  });

  it('AI 失败按契约错误原样传递，不保存半成品', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'failed', code: 'server_error', message: '上游 502' });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'server_error');
    assert.equal(harness.storage.noteWrites.length, 0);
  });

  it('存储拒绝写入时保留简记并说明原因', async () => {
    const harness = createHarness();
    harness.storage.noteStatus = 'denied';
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });

    const { result } = await previewAndGenerate(harness, { material: abstractOnlyMaterial() });

    assert.equal(result.status, 'partial');
    assert.ok(result.value);
    assert.match(result.note ?? '', /简记未保存/);
  });

  it('契约方法 buildNote 默认只用摘要，并自动完成预览确认', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });

    const result = await harness.service.buildNote(fulltextMaterial(), harness.ctx);

    assert.equal(result.status, 'success');
    assert.equal(harness.ai.previews.length, 1);
    assert.equal(harness.ai.generated[0]?.materials.length, 1);
    assert.equal(harness.ai.generated[0]?.materials[0]?.kind, 'abstract');
    assert.ok(harness.ai.generated[0]?.confirmation?.previewId);
  });
});

describe('契约 v1.1.2 适配', () => {
  it('buildNote 的 options 可显式选择全文', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({
        keyFindings: ['准确率提升 45.2%', '纳入 1200 名受试者'],
        limitations: ['样本集中在单一中心，外部效度有限。'],
        unknownFields: [],
        evidenceRefs: ['frag-1', 'frag-2', 'frag-3'],
      }),
    });

    const result = await harness.service.buildNote(fulltextMaterial(), harness.ctx, { useFulltext: true });

    assert.equal(result.status, 'success');
    assert.equal(result.value?.coverage, 'fulltext');
    assert.equal(harness.ai.generated[0]?.materials.length, 3);
    assert.ok(harness.ai.generated[0]?.materials.every((item) => item.kind === 'fulltext'));
  });

  it('buildNote 复用传入的 previewId，不再重复预览', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });
    const preview = await harness.service.previewNote({ material: abstractOnlyMaterial() }, harness.ctx);

    const result = await harness.service.buildNote(abstractOnlyMaterial(), harness.ctx, {
      previewId: preview.value?.previewId,
    });

    assert.equal(result.status, 'success');
    assert.equal(harness.ai.previews.length, 1);
    assert.equal(harness.ai.generated.length, 1);
  });

  it('buildNote 未传 previewId 时仍强制预览确认', async () => {
    const harness = createHarness();
    harness.ai.enqueue({ kind: 'value', raw: rawNote() });

    const result = await harness.service.buildNote(abstractOnlyMaterial(), harness.ctx, { force: true });

    assert.equal(result.status, 'success');
    assert.equal(harness.ai.previews.length, 1);
    assert.equal(harness.ai.generated[0]?.confirmation?.previewId, 'ai-preview-1');
  });

  it('未显式配置上下文上限时使用 AiService.readConfig?.()', async () => {
    const harness = createHarness();
    harness.ai.config = {
      providerId: 'fake-provider',
      baseUrl: 'https://api.example.invalid/v1',
      model: 'fake-model',
      timeoutMs: 60_000,
      maxConcurrency: 1,
      contextLimitTokens: 500,
      credential: null,
    };

    const preview = await harness.service.previewNote(
      { material: fulltextMaterial(), useFulltext: true },
      harness.ctx,
    );

    assert.equal(preview.status, 'failed');
    assert.match(preview.error?.message ?? '', /上下文不足/);
    assert.equal(harness.ai.previews.length, 0);
  });

  it('作者关键词优先取 PaperMaterial.authorKeywords 并可作为证据', async () => {
    const harness = createHarness();
    harness.ai.enqueue({
      kind: 'value',
      raw: rawNote({ evidenceRefs: ['abstract', 'author_keywords'] }),
    });
    const material = abstractOnlyMaterial({ authorKeywords: ['稀疏注意力', '基准评测', '稀疏注意力'] });

    const { preview, result } = await previewAndGenerate(harness, { material });

    assert.deepEqual(preview.value?.authorKeywords, ['稀疏注意力', '基准评测']);
    assert.equal(preview.value?.materials[0]?.materialId, 'author_keywords');
    assert.equal(preview.value?.materials[0]?.text, '作者关键词：稀疏注意力；基准评测');
    assert.equal(result.status, 'success');
    assert.ok(result.value?.evidenceRefs.includes('author_keywords'));
  });

  it('没有 authorKeywords 时不额外注入材料', async () => {
    const harness = createHarness();
    const preview = await harness.service.previewNote({ material: abstractOnlyMaterial() }, harness.ctx);

    assert.equal(preview.value?.materials.length, 1);
    assert.equal(preview.value?.materials[0]?.materialId, 'abstract');
    assert.deepEqual(preview.value?.authorKeywords, []);
  });

  it('读取 v1.1.2 的 NoteVariant 记录时按变体分类并保留 editedAt', async () => {
    const seed = createHarness();
    seed.ai.enqueue({ kind: 'value', raw: rawNote() });
    await previewAndGenerate(seed, { material: abstractOnlyMaterial() });
    const aiNote = seed.storage.notes[0];
    assert.ok(aiNote);
    const userNote = {
      ...aiNote,
      oneLine: '用户改写的概括。',
      promptVersion: `${aiNote.promptVersion}${USER_EDIT_PROMPT_SUFFIX}`,
    };
    const variantStorage = createVariantNotesStorage([
      { variant: 'ai_generated', note: aiNote, editedAt: null },
      { variant: 'user_edited', note: userNote, editedAt: '2026-02-03T04:05:06.000Z' },
    ]);
    const harness = createHarness({ storage: variantStorage });

    const state = await harness.service.readNoteState(ITEM, abstractOnlyMaterial(), harness.ctx);

    assert.equal(state.value?.user?.note.oneLine, '用户改写的概括。');
    assert.equal(state.value?.user?.editedAt, '2026-02-03T04:05:06.000Z');
    assert.equal(state.value?.ai?.oneLine, aiNote.oneLine);
    assert.equal(state.value?.preferred?.variant, 'user_edited');
  });
});

describe('remark 共享通道', () => {
  it('没有 remark 时写入一句话概括', async () => {
    const harness = createHarness();

    const result = await harness.service.writeRemark(
      { item: ITEM, oneLine: '提出稀疏注意力方法，准确率提升 45.2%。' },
      harness.ctx,
    );

    assert.equal(result.value?.status, 'written');
    assert.equal(harness.extra.value, 'remark: 提出稀疏注意力方法，准确率提升 45.2%。');
  });

  it('已有 remark 时不覆盖，需用户手动确认', async () => {
    const harness = createHarness();
    harness.extra.value = 'PMID: 123\nremark: 已有的一句话';

    const skipped = await harness.service.writeRemark(
      { item: ITEM, oneLine: '新的概括。' },
      harness.ctx,
    );

    assert.equal(skipped.value?.status, 'skipped');
    assert.equal(skipped.value?.previous, '已有的一句话');
    assert.match(skipped.value?.reason ?? '', /未覆盖/);
    assert.equal(harness.extra.value, 'PMID: 123\nremark: 已有的一句话');
    assert.equal(harness.extra.writes.length, 0);

    const overwritten = await harness.service.writeRemark(
      { item: ITEM, oneLine: '新的概括。', confirmOverwrite: true },
      harness.ctx,
    );
    assert.equal(overwritten.value?.status, 'written');
    assert.equal(harness.extra.value, 'PMID: 123\nremark: 新的概括。');
  });

  it('没有 remark 行时插入，并原样保留其它 extra 行', async () => {
    const harness = createHarness();
    harness.extra.value = 'PMID: 123\narXiv: 2401.00001';

    const result = await harness.service.writeRemark({ item: ITEM, oneLine: '一句话概括。' }, harness.ctx);

    assert.equal(result.value?.status, 'written');
    assert.equal(harness.extra.value, 'PMID: 123\narXiv: 2401.00001\nremark: 一句话概括。');
  });

  it('只写一句话：多句输入被截断为第一句', async () => {
    const harness = createHarness();

    const result = await harness.service.writeRemark(
      { item: ITEM, oneLine: '第一句概括。第二句不该写进去。' },
      harness.ctx,
    );

    assert.equal(result.value?.remark, '第一句概括。');
    assert.equal(harness.extra.value, 'remark: 第一句概括。');
  });

  it('没有 extra 写入能力时降级为 denied，不直接访问 Zotero', async () => {
    const harness = createHarness({ extra: null });

    const result = await harness.service.writeRemark({ item: ITEM, oneLine: '一句话概括。' }, harness.ctx);

    assert.equal(result.value?.status, 'denied');
    assert.match(result.value?.reason ?? '', /不直接访问 Zotero/);
    assert.equal(harness.extra.writes.length, 0);
  });
});
