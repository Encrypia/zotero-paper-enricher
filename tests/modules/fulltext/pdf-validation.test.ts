import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  binaryFixtureBytes,
  bytesFromText,
  hasPdfMagic,
  htmlFixtureBytes,
  isPdfContentType,
  looksLikeHtml,
  normalizeContentType,
  pdfFixtureBytes,
  validateFileResponse,
} from '../../../src/modules/fulltext/index.js';

const MAX = 1_000_000;

describe('下载内容校验', () => {
  it('%PDF- 文件头 + application/pdf 判定为 PDF', () => {
    const result = validateFileResponse({
      bytes: pdfFixtureBytes(),
      contentType: 'application/pdf',
      declaredLength: null,
      maxBytes: MAX,
    });
    assert.equal(result.ok, true);
    assert.equal(result.isPdf, true);
    assert.equal(result.code, 'pdf');
    assert.equal(result.message, null);
    assert.equal(result.byteSize, pdfFixtureBytes().length);
  });

  it('HTML 登录页判定为失败（invalid html），不当作 PDF', () => {
    const result = validateFileResponse({
      bytes: htmlFixtureBytes('Sign in to continue'),
      contentType: 'text/html; charset=utf-8',
      declaredLength: null,
      maxBytes: MAX,
    });
    assert.equal(result.ok, false);
    assert.equal(result.isPdf, false);
    assert.equal(result.code, 'html');
    assert.match(result.message ?? '', /登录页|HTML/);
  });

  it('声明 PDF 但缺少文件头 → invalid_pdf', () => {
    const result = validateFileResponse({
      bytes: binaryFixtureBytes('not a pdf at all'),
      contentType: 'application/pdf',
      declaredLength: null,
      maxBytes: MAX,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'invalid_pdf');
    assert.match(result.message ?? '', /%PDF-/);
  });

  it('非 PDF 的合法文件保留 non_pdf，交由上层标 partial', () => {
    const result = validateFileResponse({
      bytes: binaryFixtureBytes('PK epub content'),
      contentType: 'application/epub+zip',
      declaredLength: null,
      maxBytes: MAX,
    });
    assert.equal(result.ok, true);
    assert.equal(result.isPdf, false);
    assert.equal(result.code, 'non_pdf');
    assert.match(result.message ?? '', /epub/);
  });

  it('字节数与声明长度不一致 → truncated', () => {
    const bytes = pdfFixtureBytes();
    const result = validateFileResponse({
      bytes,
      contentType: 'application/pdf',
      declaredLength: bytes.length + 10,
      maxBytes: MAX,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'truncated');
  });

  it('空响应 → empty', () => {
    const result = validateFileResponse({
      bytes: new Uint8Array(0),
      contentType: 'application/pdf',
      declaredLength: null,
      maxBytes: MAX,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'empty');
  });

  it('超过字节上限 → oversized', () => {
    const result = validateFileResponse({
      bytes: pdfFixtureBytes(2048),
      contentType: 'application/pdf',
      declaredLength: null,
      maxBytes: 100,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'oversized');
  });

  it('允许 %PDF- 出现在前 1024 字节内（规范允许文件头前有杂字节）', () => {
    const junk = bytesFromText('junk-prefix\n');
    const body = pdfFixtureBytes(64);
    const bytes = new Uint8Array(junk.length + body.length);
    bytes.set(junk, 0);
    bytes.set(body, junk.length);
    assert.equal(hasPdfMagic(bytes), true);
  });

  it('HTML 嗅探与内容类型规范化', () => {
    assert.equal(looksLikeHtml(bytesFromText('  <!doctype html><html></html>')), true);
    assert.equal(looksLikeHtml(pdfFixtureBytes()), false);
    assert.equal(normalizeContentType('Application/PDF; charset=binary'), 'application/pdf');
    assert.equal(normalizeContentType(null), null);
    assert.equal(isPdfContentType('application/x-pdf'), true);
    assert.equal(isPdfContentType('text/html'), false);
  });

  it('服务端以 application/octet-stream 返回 PDF 时按文件头判定', () => {
    const result = validateFileResponse({
      bytes: pdfFixtureBytes(),
      contentType: 'application/octet-stream',
      declaredLength: null,
      maxBytes: MAX,
    });
    assert.equal(result.ok, true);
    assert.equal(result.isPdf, true);
    assert.equal(result.code, 'pdf');
  });
});
