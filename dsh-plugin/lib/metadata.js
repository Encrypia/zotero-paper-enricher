/**
 * 候选文献的元数据补全（题名之外的"能判断相关性"的信息）。
 *
 * 为什么放在 DSH 这边：推荐出来的候选还没进文库，Zotero 端的 get_abstract 读不到；
 * 而 DOI 的公开元数据可以直接取。这里只做只读查询，不写任何地方。
 *
 * 来源与顺序：
 *   1. Crossref —— 摘要质量较稳（JATS 标签需剥离），覆盖 DOI 注册商最广；
 *   2. OpenAlex —— Crossref 缺摘要时兜底，并补 topics（受控概念，比作者关键词一致）。
 * 任一来源缺失都返回 null，并记录缺失原因：**不猜、不补写**。
 */

const JATS_TAG = /<[^>]+>/g;
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };

/** 去掉 JATS/HTML 标签与实体，压成一行。 */
export function plainAbstract(value) {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(JATS_TAG, ' ')
    .replace(/&[a-z]+;|&#\d+;/gi, (entity) => ENTITIES[entity] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

/** OpenAlex 把摘要存成"词 → 位置"的倒排表，这里还原成正常顺序。 */
export function abstractFromInvertedIndex(index) {
  if (!index || typeof index !== 'object') return null;
  const slots = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) {
      if (typeof position === 'number') slots[position] = word;
    }
  }
  const text = slots.filter(Boolean).join(' ').trim();
  return text || null;
}

function firstString(value) {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : null;
  return typeof value === 'string' ? value : null;
}

async function getJson(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'dsh-zotero-paper-enricher/0.1 (metadata lookup)' },
    });
    if (!response.ok) return { ok: false, status: response.status };
    return { ok: true, data: await response.json() };
  } catch (error) {
    return { ok: false, status: null, error: String(error.message).slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 取一个 DOI 的判断材料。
 *
 * 返回 `{ doi, abstract, topics, citedBy, sources, missing }`：
 * - `abstract` 已剥标签、截到 `maxAbstractChars`；没有就是 null；
 * - `topics` 来自 OpenAlex 的受控概念，缺失时为空数组；
 * - `missing` 说明哪一项没拿到，便于向用户如实说明覆盖。
 */
export async function fetchWorkMetadata(doi, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxChars = options.maxAbstractChars ?? 900;
  const normalized = String(doi ?? '').trim();
  const result = { doi: normalized, abstract: null, topics: [], citedBy: null, sources: [], missing: [] };
  if (!normalized) {
    result.missing.push('缺少 DOI');
    return result;
  }
  if (typeof fetchImpl !== 'function') {
    result.missing.push('当前运行时没有 fetch');
    return result;
  }

  const crossref = await getJson(fetchImpl, `https://api.crossref.org/works/${encodeURIComponent(normalized)}`, timeoutMs);
  if (crossref.ok) {
    const message = crossref.data?.message ?? {};
    result.sources.push('crossref');
    const abstract = plainAbstract(message.abstract);
    if (abstract) result.abstract = abstract.slice(0, maxChars);
    if (typeof message['is-referenced-by-count'] === 'number') result.citedBy = message['is-referenced-by-count'];
  } else {
    result.missing.push(`Crossref ${crossref.status ?? '失败'}`);
  }

  const openAlex = await getJson(
    fetchImpl,
    `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(normalized)}?mailto=dsh-zotero@example.invalid`,
    timeoutMs,
  );
  if (openAlex.ok) {
    result.sources.push('openalex');
    if (!result.abstract) {
      const abstract = abstractFromInvertedIndex(openAlex.data?.abstract_inverted_index);
      if (abstract) result.abstract = abstract.slice(0, maxChars);
    }
    const topics = Array.isArray(openAlex.data?.topics)
      ? openAlex.data.topics.map((topic) => topic?.display_name).filter((name) => typeof name === 'string')
      : [];
    result.topics = topics.slice(0, 4);
    if (result.citedBy === null && typeof openAlex.data?.cited_by_count === 'number') {
      result.citedBy = openAlex.data.cited_by_count;
    }
  } else {
    result.missing.push(`OpenAlex ${openAlex.status ?? '失败'}`);
  }

  if (!result.abstract) result.missing.push('无可用摘要');
  if (!result.topics.length) result.missing.push('无主题概念');
  return result;
}

/**
 * 并发补全多个 DOI，带上限避免把公开接口打爆。
 *
 * 单个失败不影响其它：结果按输入顺序返回，失败的项 `abstract` 为 null。
 */
export async function enrichCandidates(dois, options = {}) {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 8));
  const results = new Array(dois.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, dois.length) }, async () => {
    while (cursor < dois.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fetchWorkMetadata(dois[index], options);
    }
  });
  await Promise.all(workers);
  return results;
}
