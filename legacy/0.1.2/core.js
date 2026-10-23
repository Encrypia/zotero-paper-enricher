/* Portable data validation. No library writes or network effects in this file. */
(function (root) {
  'use strict';
  function doi(value) {
    let s = String(value || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi\s*:\s*/i, '');
    try { s = decodeURIComponent(s); } catch (_) {}
    return /^10\.\d{4,9}\/[^\s<>"\x00-\x1f]+$/i.test(s) ? s.toLowerCase() : '';
  }
  function clean(value) {
    return String(value || '').replace(/<\/(?:jats:)?(?:p|title|sec)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => Number(n) < 0x110000 ? String.fromCodePoint(Number(n)) : '')
      .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function crossref(message, expected) {
    if (!doi(expected) || doi(message?.DOI) !== doi(expected)) throw new Error('DOI 不匹配，已拒绝写入');
    return clean(message.abstract);
  }
  function europe(record, expected) {
    if (!doi(expected) || doi(record?.doi) !== doi(expected)) return '';
    return clean(record.abstractText);
  }
  function extractAbstract(text) {
    const t = String(text || '').replace(/\r/g, '');
    const start = /(?:^|\n)\s*(?:abstract|摘\s*要)\s*[:：.\-–]?\s*/i.exec(t);
    if (!start) return '';
    let body = t.slice(start.index + start[0].length);
    const end = /(?:\n\s*(?:key\s*words?|index terms|关键词|关\s*键\s*词|(?:1[.、\s]*)?introduction|引言|绪论)\b|\n\s*1[.、]\s)/i.exec(body);
    if (!end) return ''; // Do not guess where an unbounded first-page passage ends.
    body = clean(body.slice(0, end.index)).replace(/\n/g, ' ');
    return body.length >= 80 && body.length <= 12000 ? body : '';
  }
  function shouldWrite(current, candidate) { return !String(current || '').trim() && clean(candidate).length >= 40; }
  function classifyError(error) {
    const status = error?.status || error?.xmlhttp?.status;
    if (status === 429) return '来源限流（429），可稍后重试';
    if (status === 401 || status === 403) return `来源拒绝访问（${status}）`;
    if (/timeout|timed out/i.test(String(error))) return '来源请求超时';
    return String(error?.message || error || '未知错误').replace(/(?:Bearer\s+|sk-)[\w.-]+/gi, '[REDACTED]').slice(0, 300);
  }
  const api = {doi, clean, crossref, europe, extractAbstract, shouldWrite, classifyError};
  root.PaperEnricherCore = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
