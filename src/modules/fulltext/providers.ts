import { fillUrlTemplate } from '../../contracts/settings.js';
import type { CustomHttpSource } from '../../contracts/settings.js';
import { validateCustomSourceUrl } from '../../contracts/http.js';
import type { FulltextSource } from '../../contracts/fulltext.js';
import type { WorkIdentity } from '../../contracts/identity.js';

/**
 * 来源计划：把身份与用户设置翻译成一组可探测目标。
 *
 * 本模块不内置任何"全文全覆盖"数据源：只有 arXiv 与 DOI 解析两个通用入口，
 * 其余靠用户自定义来源（CustomHttpSource）。真正的下载与校验交由 service 完成。
 */
export const BUILTIN_FULLTEXT_PROVIDER_IDS = ['arxiv', 'doi'] as const;

export type BuiltinFulltextProviderId = (typeof BUILTIN_FULLTEXT_PROVIDER_IDS)[number];

export interface UrlProbeTarget {
  kind: 'url';
  providerId: string;
  source: FulltextSource;
  url: string;
  accept: string | null;
}

export interface CustomProbeTarget {
  kind: 'custom';
  providerId: string;
  source: FulltextSource;
  url: string;
  custom: CustomHttpSource;
  headers: Record<string, string>;
}

export type ProbeTarget = UrlProbeTarget | CustomProbeTarget;

export interface ProviderPlan {
  targets: ProbeTarget[];
  notes: string[];
}

export interface ProviderPlanInput {
  identity: WorkIdentity;
  customSources?: readonly CustomHttpSource[];
  /** 用户设置的来源顺序（内置 id 或自定义 id）；缺省为内置在前、自定义在后。 */
  order?: readonly string[];
  /** 需要凭据头的自定义来源在缺少凭据时跳过；由集成层传入已解析的头。 */
  resolveHeaders?: (source: CustomHttpSource) => Record<string, string> | null;
}

function normalizeArxivId(value: string): string {
  const trimmed = value.trim().replace(/^arxiv:/i, '');
  return trimmed.endsWith('.pdf') ? trimmed.slice(0, -4) : trimmed;
}

export function builtinProbeTargets(identity: WorkIdentity): ProbeTarget[] {
  const targets: ProbeTarget[] = [];
  if (identity.arxivId) {
    const id = normalizeArxivId(identity.arxivId);
    if (id) {
      targets.push({
        kind: 'url',
        providerId: 'arxiv',
        source: 'repository',
        url: `https://arxiv.org/pdf/${id}`,
        accept: 'application/pdf',
      });
    }
  }
  if (identity.doi) {
    const doi = identity.doi.trim();
    if (doi) {
      targets.push({
        kind: 'url',
        providerId: 'doi',
        source: 'publisher',
        url: `https://doi.org/${doi}`,
        accept: 'application/pdf',
      });
    }
  }
  return targets;
}

function templateValues(identity: WorkIdentity): Partial<Record<string, string | null>> {
  return {
    doi: identity.doi,
    pmid: identity.pmid,
    arxiv: identity.arxivId,
    openalex: identity.openAlexId,
    title: identity.title,
    issn: identity.journal.issn ?? identity.journal.issnL,
    year: identity.year === null ? null : String(identity.year),
  };
}

const CREDENTIAL_PLACEHOLDER = '$credential';

function hasCredentialHeader(source: CustomHttpSource): boolean {
  return Object.values(source.headers ?? {}).some((value) => value.startsWith(CREDENTIAL_PLACEHOLDER));
}

function customProbeTargets(
  identity: WorkIdentity,
  sources: readonly CustomHttpSource[],
  planNotes: string[],
  resolveHeaders: ProviderPlanInput['resolveHeaders'],
): ProbeTarget[] {
  const targets: ProbeTarget[] = [];
  const values = templateValues(identity);

  for (const source of sources) {
    if (!source.enabled) continue;
    if (source.field !== 'fulltext') continue;

    const label = source.label || source.id;
    if (hasCredentialHeader(source) && !resolveHeaders) {
      planNotes.push(`自定义来源 ${label} 需要凭据，但未注入凭据解析器，已跳过`);
      continue;
    }

    const { url, missing } = fillUrlTemplate(source.urlTemplate, values);
    if (missing.length > 0) {
      planNotes.push(`自定义来源 ${label} 缺少占位符 ${missing.map((name) => `{${name}}`).join('、')}，已跳过`);
      continue;
    }
    const urlIssues = validateCustomSourceUrl(url);
    if (urlIssues.length > 0) {
      planNotes.push(`自定义来源 ${label} 地址无效（${urlIssues.join('；')}），已跳过`);
      continue;
    }

    targets.push({
      kind: 'custom',
      providerId: `custom:${source.id}`,
      source: 'unknown',
      url,
      custom: source,
      headers: resolveHeaders ? resolveHeaders(source) ?? {} : { ...(source.headers ?? {}) },
    });
  }
  return targets;
}

export function planProbeTargets(input: ProviderPlanInput): ProviderPlan {
  const notes: string[] = [];
  const builtin = builtinProbeTargets(input.identity);
  const custom = customProbeTargets(input.identity, input.customSources ?? [], notes, input.resolveHeaders);
  const available = new Map<string, ProbeTarget>();
  const defaultOrder: string[] = [];

  for (const target of [...builtin, ...custom]) {
    available.set(target.providerId, target);
    defaultOrder.push(target.providerId);
  }

  const ordered: ProbeTarget[] = [];
  const seen = new Set<string>();
  for (const id of input.order ?? []) {
    // 设置里自定义来源写作 'custom-1'，探测目标写作 'custom:custom-1'，两种都接受。
    const target = available.get(id) ?? available.get(`custom:${id}`);
    if (!target || seen.has(target.providerId)) continue;
    ordered.push(target);
    seen.add(target.providerId);
  }
  for (const id of defaultOrder) {
    const target = available.get(id);
    if (!target || seen.has(id)) continue;
    ordered.push(target);
    seen.add(id);
  }

  if (!input.identity.item) {
    notes.push('身份不含库内条目，只能使用外部来源');
  }

  return { targets: ordered, notes };
}
