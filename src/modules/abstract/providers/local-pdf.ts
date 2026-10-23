import { fieldLocator, fragmentLocator } from '../../../contracts/evidence.js';
import { TaskCancelledError } from '../../../core/cancellation.js';
import { createProviderError } from '../../../contracts/errors.js';
import { ProviderRequestError } from '../http.js';
import { extractPdfAbstract } from '../text.js';
import type { AbstractProvider } from './types.js';

const ID = 'local_pdf';

/** 0.1.6 只读前三页；再往后通常是正文，噪声大且慢。 */
export const PDF_ABSTRACT_PAGES = 3;

export const PDF_BOUNDARY_AMBIGUOUS_NOTE =
  'PDF 首页有「摘要/Abstract」标题，但未找到结束边界（关键词/引言），为避免截取正文未采用；需人工核查或手动粘贴';
export const PDF_OCR_REQUIRED_NOTE = 'PDF 没有文本层（扫描件），需要 OCR；首版不支持 OCR，需人工处理';

export const localPdfProvider: AbstractProvider = {
  id: ID,
  label: '本地 PDF 前三页',
  runnableWithoutDoi: true,
  async find({ identity, ctx, pdfText }) {
    if (!identity.item) return { status: 'skipped', reason: '没有库内条目，无法读取附件' };
    if (!pdfText) return { status: 'skipped', reason: '未接入全文抽取服务' };

    const extracted = await pdfText.readFirstPages(identity.item, PDF_ABSTRACT_PAGES, ctx);
    if (extracted.status === 'cancelled') throw new TaskCancelledError();
    if (extracted.status === 'failed') {
      throw new ProviderRequestError(
        extracted.error ?? createProviderError({ message: '读取 PDF 文本失败', provider: ID }),
      );
    }
    const value = extracted.value;
    if (!value) {
      return { status: 'not_found', notes: [extracted.note ?? '未能读取 PDF 文本'] };
    }
    if (value.ocrRequired) return { status: 'not_found', notes: [PDF_OCR_REQUIRED_NOTE] };
    const text = value.fragments.map((fragment) => fragment.text).join('\n');
    if (!text.trim()) return { status: 'not_found', notes: [PDF_OCR_REQUIRED_NOTE] };

    const outcome = extractPdfAbstract(text);
    switch (outcome.status) {
      case 'no_heading':
        return { status: 'not_found', notes: ['PDF 前 3 页未找到「摘要/Abstract」标题'] };
      case 'ambiguous_boundary':
        return { status: 'not_found', notes: [PDF_BOUNDARY_AMBIGUOUS_NOTE] };
      case 'out_of_range':
        return {
          status: 'not_found',
          notes: [`PDF 摘要长度 ${outcome.characters} 字符，超出 80–12000 区间，未采用；需人工核查`],
        };
      case 'extracted': {
        const first = value.fragments[0];
        return {
          status: 'found',
          text: outcome.text,
          sourceUrl: null,
          method: 'pdf',
          locator: first ? (first.locator.kind === 'page' ? first.locator : fragmentLocator(first.fragmentId)) : fieldLocator('attachment'),
          matchedByTitleOnly: false,
          notes: [`已读取 ${value.pageCount ?? PDF_ABSTRACT_PAGES} 页，摘要 ${outcome.characters} 字符`],
        };
      }
    }
  },
};
