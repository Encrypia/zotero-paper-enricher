import assert from 'node:assert/strict';
import test from 'node:test';
import { createZoteroFulltextGateway, createPdfTextSource } from '../../src/app/adapters/fulltext-gateway.js';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';

test('完整 PDF 读取不限制 20 页或 40 个片段，末尾证据保留', async () => {
  const text = 'Complete PDF original text for extraction. '.repeat(4000) + 'FINAL_PDF_EVIDENCE';
  const zotero = createFakeZotero({ items: [{ key: 'PAPER', attachments: [{ key: 'PDF', contentType: 'application/pdf', fileExists: true }] }], pdfText: { PDF: text } });
  let maxPages: number | null | undefined;
  const worker = zotero.PDFWorker!.getFullText.bind(zotero.PDFWorker);
  zotero.PDFWorker!.getFullText = async (id, pages, priority, password) => { maxPages = pages; return worker(id, pages, priority, password); };
  const source = createPdfTextSource(createZoteroFulltextGateway(zotero));
  const result = await source.readAllPages({ libraryId: 1, itemKey: 'PAPER' }, createMockJobContext());
  assert.equal(maxPages, null);
  assert.equal(result.status, 'success');
  assert.ok(result.value!.pageCount! > 20);
  assert.ok(result.value!.fragments.length > 40);
  assert.match(result.value!.fragments.at(-1)!.text, /FINAL_PDF_EVIDENCE/);
});

test('PDF worker 只返回部分页面时拒绝将其当作完整全文', async () => {
  const zotero = createFakeZotero({ items: [{ key: 'PAPER', attachments: [{ key: 'PDF', contentType: 'application/pdf', fileExists: true }] }], pdfText: { PDF: 'partial text' } });
  zotero.PDFWorker!.getFullText = async () => ({ text: 'partial text', totalPages: 50, extractedPages: 20 });
  const result = await createPdfTextSource(createZoteroFulltextGateway(zotero)).readAllPages({ libraryId: 1, itemKey: 'PAPER' }, createMockJobContext());
  assert.equal(result.status, 'failed');
  assert.equal(result.value, null);
});
