/**
 * 中文库检索入口（半自动）。
 *
 * 中文期刊与国内学位论文的全文只在 CNKI/万方这类中文库里，接口不公开、页面结构也常变，
 * 自动下载既不稳定，也违反这些库的用户协议。这里只做一件事：按条目已有的题名、刊名/学校、
 * 年份拼好检索地址，用系统浏览器打开（配置了学校代理时走代理），由用户在库里自己下载。
 * 下载后的 PDF 用同一条目的「导入已下载 PDF」挂回去。
 */
export interface CnSearchInput {
  title: string | null;
  journalTitle?: string | null;
  year?: number | null;
  /** 学位论文的学位授予单位。 */
  university?: string | null;
}

export interface CnSearchTarget {
  label: string;
  url: string;
}

const QUOTE = (value: string): string => encodeURIComponent(value.trim());

/** 检索词：题名优先，接着是刊名（或学校）与年份，便于在库里一次命中。 */
export function cnSearchKeywords(input: CnSearchInput): string {
  return [input.title, input.journalTitle, input.university, input.year ? String(input.year) : null]
    .map((value) => (value ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

export function cnSearchTargets(input: CnSearchInput): CnSearchTarget[] {
  const keywords = cnSearchKeywords(input);
  if (!keywords) return [];
  const query = QUOTE(keywords);
  return [
    { label: '机构权限检索 CNKI', url: `https://kns.cnki.net/kns8s/defaultresult/index?kw=${query}` },
    { label: '机构权限检索 万方', url: `https://s.wanfangdata.com.cn/paper?q=${query}` },
  ];
}
