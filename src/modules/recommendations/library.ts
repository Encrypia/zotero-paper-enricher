import { createProviderError } from '../../contracts/errors.js';
import { AUTO_WRITE_CONFIDENCE, hasStrongIdentifier, type CollectionRef, type ItemRef, type WorkIdentity } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createProvenance } from '../../contracts/provenance.js';
import { failed, succeeded, type ProviderResult } from '../../contracts/results.js';
import type { ItemAddOutcome } from '../../contracts/storage.js';
import type { AddToLibraryRequest, CollectionItemSource, LibraryAddPlan } from './types.js';
import type { StorageService } from '../../contracts/storage.js';

export interface LibraryAddDeps {
  storage: StorageService;
  collections?: CollectionItemSource;
}

const DENIED_NO_CONFIRM = '加入文库必须由用户显式触发（confirmed=true），本次未写入任何数据';
const DENIED_NO_STRONG_ID = '缺少 DOI / PMID 等强标识符，无法可靠查重；请人工核验后手动添加';
const DENIED_LOW_CONFIDENCE = '身份匹配置信度低于 0.9，需人工复核后再加入文库';

function deniedPlan(reason: string, target: CollectionRef | null, existingItem: ItemRef | null): LibraryAddPlan {
  return { action: 'denied', reason, existingItem, target };
}

function provenanceOf(ctx: JobContext) {
  return createProvenance({
    provider: 'recommendations',
    fetchedAt: ctx.now(),
    method: 'storage-write',
  });
}

/**
 * 计算加入文库的动作（不写任何数据）。
 *
 * - 已在文库且给了目标收藏夹 → `link_existing`（不新建条目）；
 * - 已在文库但没给目标收藏夹 → `already_present`；
 * - 不在文库 → `create_item`，但必须通过强标识符与重复检查。
 */
export async function planLibraryAdd(
  work: WorkIdentity,
  target: CollectionRef | null,
  existingItem: ItemRef | null,
  deps: LibraryAddDeps,
  ctx: JobContext,
): Promise<ProviderResult<LibraryAddPlan>> {
  const provenance = provenanceOf(ctx);

  if (!hasStrongIdentifier(work)) {
    return succeeded(deniedPlan(DENIED_NO_STRONG_ID, target, existingItem), provenance);
  }
  if (work.matchConfidence < AUTO_WRITE_CONFIDENCE) {
    return succeeded(deniedPlan(DENIED_LOW_CONFIDENCE, target, existingItem), provenance);
  }

  let item = existingItem ?? work.item ?? null;
  if (!item && deps.collections?.findByWorkIdentity) {
    try {
      const found = await deps.collections.findByWorkIdentity(work, ctx);
      if (found.status === 'success' || found.status === 'partial') item = found.value ?? null;
      else if (found.status === 'failed') {
        return failed<LibraryAddPlan>(
          found.error ?? createProviderError({ message: '库内查重失败', provider: 'collections' }),
          found.attempts,
        );
      }
    } catch (error) {
      return failed<LibraryAddPlan>(createProviderError({
        message: `库内查重失败：${error instanceof Error ? error.message : String(error)}`,
        provider: 'collections',
      }));
    }
  }

  if (item && target) {
    return succeeded<LibraryAddPlan>(
      { action: 'link_existing', reason: '条目已在文库，直接加入目标收藏夹，不新建条目', existingItem: item, target },
      provenance,
    );
  }
  if (item) {
    return succeeded<LibraryAddPlan>(
      { action: 'already_present', reason: '条目已在文库；未指定目标收藏夹，未做修改', existingItem: item, target },
      provenance,
    );
  }
  return succeeded<LibraryAddPlan>(
    {
      action: 'create_item',
      reason: target ? '条目不在文库，将按标识创建并加入目标收藏夹' : '条目不在文库，将按标识创建',
      existingItem: null,
      target,
    },
    provenance,
  );
}

/**
 * 执行加入文库（唯一写入入口）。
 *
 * 必须由用户显式触发（`confirmed=true`）；写入集中委托给注入的 `StorageService`，
 * 本模块不直接调用 Zotero API。权限、重复检查与撤销令牌由 storage 返回。
 */
export async function addRecommendationToLibrary(
  request: AddToLibraryRequest,
  deps: LibraryAddDeps,
  ctx: JobContext,
): Promise<ProviderResult<ItemAddOutcome>> {
  const provenance = provenanceOf(ctx);

  if (!request.confirmed) {
    return succeeded<ItemAddOutcome>(
      { status: 'denied', item: null, reason: DENIED_NO_CONFIRM, undoToken: null },
      provenance,
    );
  }
  if (ctx.signal.aborted) {
    return failed<ItemAddOutcome>(createProviderError({ message: '任务已取消', cancelled: true, provider: 'recommendations' }));
  }

  const plan = await planLibraryAdd(
    request.work,
    request.target,
    request.existingItem ?? request.work.item ?? null,
    deps,
    ctx,
  );
  if (plan.status === 'failed') {
    return failed<ItemAddOutcome>(
      plan.error ?? createProviderError({ message: '无法规划加入文库', provider: 'recommendations' }),
      plan.attempts,
    );
  }
  const value = plan.value;
  if (!value || value.action === 'denied') {
    return succeeded<ItemAddOutcome>(
      { status: 'denied', item: value?.existingItem ?? null, reason: value?.reason ?? DENIED_NO_STRONG_ID, undoToken: null },
      provenance,
    );
  }
  if (value.action === 'already_present') {
    return succeeded<ItemAddOutcome>(
      { status: 'already_present', item: value.existingItem, reason: value.reason, undoToken: null },
      provenance,
    );
  }
  if (value.action === 'link_existing') {
    if (!value.existingItem || !value.target) {
      return succeeded<ItemAddOutcome>(
        { status: 'denied', item: value.existingItem, reason: '缺少目标收藏夹，无法加入', undoToken: null },
        provenance,
      );
    }
    return deps.storage.addExistingItemToCollection(value.existingItem, value.target, ctx);
  }

  if (value.existingItem) {
    // 查重发现库内已有条目：不新建，改为入夹。
    if (!value.target) {
      return succeeded<ItemAddOutcome>(
        { status: 'already_present', item: value.existingItem, reason: '条目已在文库；未指定目标收藏夹', undoToken: null },
        provenance,
      );
    }
    return deps.storage.addExistingItemToCollection(value.existingItem, value.target, ctx);
  }
  return deps.storage.addItemFromIdentity(request.work, request.target, ctx);
}

export { DENIED_NO_CONFIRM, DENIED_NO_STRONG_ID, DENIED_LOW_CONFIDENCE };
