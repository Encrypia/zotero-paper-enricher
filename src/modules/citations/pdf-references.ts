import { notRequested, type ProviderResult } from '../../contracts/results.js';
import type { CitationEdge } from '../../contracts/citations.js';
import type { ReferenceListParser } from './types.js';

/**
 * PDF 参考文献解析的占位实现。
 *
 * 首版只保留接口、默认关闭：不做版面解析，不复制任何第三方插件的解析代码。
 * 将来接入时由 12 决定使用哪个实现，本模块只消费「参考文献 → 未解析记录」的结果。
 */
export function createDisabledReferenceParser(): ReferenceListParser {
  return {
    id: 'pdf_references_disabled',
    label: 'PDF 参考文献解析（未启用）',
    enabledByDefault: false,
    async parse(): Promise<ProviderResult<CitationEdge[]>> {
      const result = notRequested<CitationEdge[]>();
      result.note = 'PDF 参考文献解析首版未实现，接口保留、默认关闭';
      return result;
    },
  };
}

/** 服务是否接受了一个可用的解析器；默认关闭时返回 false。 */
export function isReferenceParserEnabled(parser: ReferenceListParser | undefined): boolean {
  return Boolean(parser && parser.enabledByDefault && parser.id !== 'pdf_references_disabled');
}
