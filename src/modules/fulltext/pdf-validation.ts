/**
 * 下载内容校验。
 *
 * 只做三件事：PDF magic bytes（%PDF-）、声明的 Content-Type、字节数一致性。
 * 不引入 PDF 解析依赖，因此 `pageCount` 一律为 null，也不据此推断页数。
 */
export type FileValidationCode = 'pdf' | 'non_pdf' | 'html' | 'invalid_pdf' | 'empty' | 'truncated' | 'oversized';

export interface FileValidationInput {
  bytes: Uint8Array;
  contentType: string | null;
  declaredLength: number | null;
  /** 允许的最大字节数；超出视为异常响应。 */
  maxBytes: number;
}

export interface FileValidation {
  /** 是否可作为全文候选（PDF 或明确的非 PDF 文件）。 */
  ok: boolean;
  isPdf: boolean;
  code: FileValidationCode;
  message: string | null;
  byteSize: number;
}

const PDF_MAGIC = '%PDF-';
/** PDF 规范允许文件头出现在前 1024 字节内。 */
const PDF_MAGIC_WINDOW = 1024;
const HTML_SNIFF_WINDOW = 512;

function asciiPrefix(bytes: Uint8Array, length: number): string {
  let text = '';
  const end = Math.min(bytes.length, length);
  for (let index = 0; index < end; index += 1) text += String.fromCharCode(bytes[index] ?? 0);
  return text;
}

export function normalizeContentType(value: string | null): string | null {
  if (!value) return null;
  const base = value.split(';')[0]?.trim().toLowerCase() ?? '';
  return base ? base : null;
}

export function isPdfContentType(value: string | null): boolean {
  const normalized = normalizeContentType(value);
  return normalized === 'application/pdf' || normalized === 'application/x-pdf';
}

export function hasPdfMagic(bytes: Uint8Array): boolean {
  return asciiPrefix(bytes, PDF_MAGIC_WINDOW).includes(PDF_MAGIC);
}

export function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = asciiPrefix(bytes, HTML_SNIFF_WINDOW).trimStart().toLowerCase();
  if (!head) return false;
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.includes('<html')
  );
}

export function validateFileResponse(input: FileValidationInput): FileValidation {
  const byteSize = input.bytes.length;
  const contentType = normalizeContentType(input.contentType);

  if (byteSize === 0) {
    return { ok: false, isPdf: false, code: 'empty', message: '响应为空，未收到文件内容', byteSize };
  }
  if (byteSize > input.maxBytes) {
    return {
      ok: false,
      isPdf: false,
      code: 'oversized',
      message: `响应 ${byteSize} 字节，超过 ${input.maxBytes} 字节上限`,
      byteSize,
    };
  }
  if (looksLikeHtml(input.bytes)) {
    return {
      ok: false,
      isPdf: false,
      code: 'html',
      message: '返回内容是 HTML 页面（可能是登录页或订阅墙），不是全文文件',
      byteSize,
    };
  }
  if (input.declaredLength !== null && input.declaredLength !== byteSize) {
    return {
      ok: false,
      isPdf: false,
      code: 'truncated',
      message: `下载不完整：声明 ${input.declaredLength} 字节，实际 ${byteSize} 字节`,
      byteSize,
    };
  }
  if (hasPdfMagic(input.bytes)) {
    return { ok: true, isPdf: true, code: 'pdf', message: null, byteSize };
  }
  if (isPdfContentType(contentType)) {
    return {
      ok: false,
      isPdf: false,
      code: 'invalid_pdf',
      message: `声明为 ${contentType} 但缺少 %PDF- 文件头`,
      byteSize,
    };
  }
  return {
    ok: true,
    isPdf: false,
    code: 'non_pdf',
    message: `非 PDF 全文（${contentType ?? '未声明类型'}）`,
    byteSize,
  };
}
