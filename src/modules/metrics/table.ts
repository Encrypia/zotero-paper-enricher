import { METRIC_SYSTEM_LABELS, type MetricSystem } from '../../contracts/metrics.js';

/**
 * 本地指标表（CSV / JSON）解析与格式校验。
 *
 * 设计约束：
 * - 零依赖，自行解析 CSV（支持双引号转义、CRLF、UTF-8 BOM）；
 * - ISSN 校验格式与校验位，年份与体系必须能识别，未知值一律拒绝而不是猜；
 * - 数值缺失保持 null，真实 0 保持 0；
 * - 同一维度（期刊 + 体系 + 年份 + 学科 + 版本 + 指标名）的重复行只保留第一条并报错。
 */
export type TableFormat = 'csv' | 'json';

export interface ImportIssue {
  line: number | null;
  column: string | null;
  message: string;
  raw: string | null;
}

export interface MetricRow {
  issn: string | null;
  issnL: string | null;
  title: string | null;
  aliases: string[];
  system: MetricSystem;
  metricName: string;
  metricYear: number | null;
  publishedVersion: string | null;
  subject: string | null;
  value: number | null;
  quartile: string | null;
  /** 来源文件中的行号（JSON 为数组下标 + 1），用于报错定位。 */
  lineNumber: number;
}

export interface MetricsTable {
  rows: MetricRow[];
  issues: ImportIssue[];
  format: TableFormat;
}

/** prefs 只允许保存这些字段；表体本身放插件数据目录。 */
export interface TableSnapshotMetadata {
  path: string;
  importedAt: string;
  contentHash: string;
  rowCount: number;
}

export const TABLE_SNAPSHOT_KEYS = ['path', 'importedAt', 'contentHash', 'rowCount'] as const;

const MIN_METRIC_YEAR = 1800;
const MAX_METRIC_YEAR = 2100;
const MAX_RAW_LENGTH = 120;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

type ColumnKey =
  | 'issn'
  | 'issnL'
  | 'title'
  | 'aliases'
  | 'system'
  | 'metricName'
  | 'metricYear'
  | 'publishedVersion'
  | 'subject'
  | 'value'
  | 'quartile';

const HEADER_MAP: ReadonlyMap<string, ColumnKey> = new Map<string, ColumnKey>([
  ['issn', 'issn'],
  ['issn_l', 'issnL'],
  ['issnl', 'issnL'],
  ['linking_issn', 'issnL'],
  ['title', 'title'],
  ['journal', 'title'],
  ['journal_title', 'title'],
  ['name', 'title'],
  ['刊名', 'title'],
  ['期刊', 'title'],
  ['期刊名', 'title'],
  ['期刊名称', 'title'],
  ['aliases', 'aliases'],
  ['alias', 'aliases'],
  ['别名', 'aliases'],
  ['曾用名', 'aliases'],
  ['期刊别名', 'aliases'],
  ['system', 'system'],
  ['metric_system', 'system'],
  ['体系', 'system'],
  ['指标体系', 'system'],
  ['来源体系', 'system'],
  ['metric_name', 'metricName'],
  ['metric', 'metricName'],
  ['指标名称', 'metricName'],
  ['指标', 'metricName'],
  ['metric_year', 'metricYear'],
  ['year', 'metricYear'],
  ['年份', 'metricYear'],
  ['指标年份', 'metricYear'],
  ['published_version', 'publishedVersion'],
  ['version', 'publishedVersion'],
  ['发布版本', 'publishedVersion'],
  ['版本', 'publishedVersion'],
  ['subject', 'subject'],
  ['category', 'subject'],
  ['discipline', 'subject'],
  ['学科', 'subject'],
  ['学科分类', 'subject'],
  ['value', 'value'],
  ['数值', 'value'],
  ['值', 'value'],
  ['指标值', 'value'],
  ['quartile', 'quartile'],
  ['partition', 'quartile'],
  ['分区', 'quartile'],
  ['分区标签', 'quartile'],
]);

const SYSTEM_ALIASES: ReadonlyMap<string, MetricSystem> = new Map<string, MetricSystem>([
  ['jif', 'jif'],
  ['if', 'jif'],
  ['影响因子', 'jif'],
  ['jcr', 'jcr_quartile'],
  ['jcr_quartile', 'jcr_quartile'],
  ['jcr_分区', 'jcr_quartile'],
  ['jcr分区', 'jcr_quartile'],
  ['cas_major', 'cas_major'],
  ['cas大类', 'cas_major'],
  ['中科院大类', 'cas_major'],
  ['cas_minor', 'cas_minor'],
  ['cas小类', 'cas_minor'],
  ['中科院小类', 'cas_minor'],
  ['other', 'other'],
  ['其他', 'other'],
]);

const CN_QUARTILE_DIGITS: ReadonlyMap<string, string> = new Map([
  ['一', '1'],
  ['二', '2'],
  ['三', '3'],
  ['四', '4'],
]);

export interface RowInput {
  issn?: unknown;
  issnL?: unknown;
  title?: unknown;
  aliases?: unknown;
  system?: unknown;
  metricName?: unknown;
  metricYear?: unknown;
  publishedVersion?: unknown;
  subject?: unknown;
  value?: unknown;
  quartile?: unknown;
}

function issue(line: number | null, column: string | null, message: string, raw: string | null): ImportIssue {
  return { line, column, message, raw: raw === null ? null : raw.slice(0, MAX_RAW_LENGTH) };
}

export function normalizeHeader(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000._-]+/g, '_');
}

/** 校验并归一化 ISSN；返回 null 表示未提供，issue 非 null 表示格式或校验位错误。 */
export function normalizeIssn(raw: string | null | undefined): { value: string | null; issue: string | null } {
  if (raw === null || raw === undefined) return { value: null, issue: null };
  const text = raw.trim();
  if (!text) return { value: null, issue: null };
  const compact = text.replace(/[\s-]/g, '').toUpperCase();
  if (!/^\d{7}[\dX]$/.test(compact)) return { value: null, issue: 'ISSN 格式无效（应为 XXXX-XXXX）' };
  if (!issnChecksumValid(compact)) return { value: null, issue: 'ISSN 校验位不正确' };
  return { value: `${compact.slice(0, 4)}-${compact.slice(4)}`, issue: null };
}

function issnChecksumValid(compact: string): boolean {
  let sum = 0;
  for (let index = 0; index < 7; index += 1) {
    const digit = Number(compact.charAt(index));
    if (!Number.isInteger(digit)) return false;
    sum += digit * (8 - index);
  }
  const checkChar = compact.charAt(7);
  const check = checkChar === 'X' ? 10 : Number(checkChar);
  if (!Number.isInteger(check)) return false;
  return check === (11 - (sum % 11)) % 11;
}

/** 体系枚举归一化；不接受未知体系（避免把任意字符串当成新体系）。 */
export function normalizeMetricSystem(raw: string | null): MetricSystem | null {
  if (!raw) return null;
  const key = raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return SYSTEM_ALIASES.get(key) ?? null;
}

export function defaultMetricName(system: MetricSystem): string {
  return METRIC_SYSTEM_LABELS[system];
}

/** Q1..Q4 统一大写；中科院 1–4 区统一为 `1区`；其他文本原样保留。 */
export function normalizeQuartile(raw: string | null): string | null {
  if (!raw) return null;
  const text = raw.normalize('NFKC').trim();
  if (!text) return null;
  const q = /^q\s*([1-4])$/i.exec(text);
  if (q) return `Q${q[1]}`;
  const zone = /^([1-4])\s*区$/.exec(text);
  if (zone) return `${zone[1]}区`;
  const cn = /^([一二三四])\s*区$/.exec(text);
  if (cn) {
    const digit = CN_QUARTILE_DIGITS.get(cn[1] ?? '');
    return digit ? `${digit}区` : text;
  }
  return text;
}

function textOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  return null;
}

function listOf(value: unknown): string[] {
  const values = Array.isArray(value) ? value : (textOf(value)?.split(/[;；|]/) ?? []);
  return values.map((item) => textOf(item)).filter((item): item is string => item !== null);
}

function yearOf(value: unknown): { value: number | null; issue: string | null } {
  const text = textOf(value);
  if (text === null) return { value: null, issue: null };
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < MIN_METRIC_YEAR || parsed > MAX_METRIC_YEAR) {
    return {
      value: null,
      issue: `指标年份无效（需 ${MIN_METRIC_YEAR}–${MAX_METRIC_YEAR} 的整数，不得用抓取年份代替）`,
    };
  }
  return { value: parsed, issue: null };
}

function numberOf(value: unknown): { value: number | null; issue: string | null } {
  if (value === null || value === undefined) return { value: null, issue: null };
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { value, issue: null } : { value: null, issue: '数值无效' };
  }
  const text = textOf(value);
  if (text === null) return { value: null, issue: null };
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return { value: null, issue: '数值无效（需为数字，缺失请留空）' };
  return { value: parsed, issue: null };
}

/** 由一行原始输入构造已校验记录；任一必填项无效则整行拒绝。 */
export function buildMetricRow(input: RowInput, lineNumber: number): { row: MetricRow | null; issues: ImportIssue[] } {
  const issues: ImportIssue[] = [];
  const raw = JSON.stringify(input).slice(0, MAX_RAW_LENGTH);
  const issn = normalizeIssn(textOf(input.issn));
  if (issn.issue) issues.push(issue(lineNumber, 'issn', issn.issue, raw));
  const issnL = normalizeIssn(textOf(input.issnL));
  if (issnL.issue) issues.push(issue(lineNumber, 'issn_l', issnL.issue, raw));
  const title = textOf(input.title);
  if (!issn.value && !issnL.value && !title) {
    issues.push(issue(lineNumber, null, '缺少期刊标识（ISSN / ISSN-L / 刊名至少一项）', raw));
  }
  const systemText = textOf(input.system);
  const system = normalizeMetricSystem(systemText);
  if (!system) {
    issues.push(
      issue(
        lineNumber,
        'system',
        `未知指标体系：${systemText ?? '（空）'}（允许 jif/jcr_quartile/cas_major/cas_minor/other）`,
        raw,
      ),
    );
  }
  const year = yearOf(input.metricYear);
  if (year.issue) issues.push(issue(lineNumber, 'metric_year', year.issue, raw));
  const value = numberOf(input.value);
  if (value.issue) issues.push(issue(lineNumber, 'value', value.issue, raw));
  if (issues.length || !system) return { row: null, issues };

  return {
    row: {
      issn: issn.value,
      issnL: issnL.value,
      title,
      aliases: listOf(input.aliases),
      system,
      metricName: textOf(input.metricName) ?? defaultMetricName(system),
      metricYear: year.value,
      publishedVersion: textOf(input.publishedVersion),
      subject: textOf(input.subject),
      value: value.value,
      quartile: normalizeQuartile(textOf(input.quartile)),
      lineNumber,
    },
    issues,
  };
}

/** 维度键：同刊同年不同体系/学科是不同记录，不能被合并。 */
export function metricDimensionKey(row: MetricRow): string {
  return [
    row.issn ?? '',
    row.issnL ?? '',
    (row.title ?? '').normalize('NFKC').trim().toLowerCase(),
    row.system,
    row.metricYear === null ? 'unknown' : String(row.metricYear),
    row.subject ?? '',
    row.publishedVersion ?? '',
    row.metricName,
  ].join('|');
}

function collectRows(
  entries: readonly { input: RowInput; line: number; raw: string | null }[],
  initialIssues: readonly ImportIssue[],
): { rows: MetricRow[]; issues: ImportIssue[] } {
  const rows: MetricRow[] = [];
  const issues = [...initialIssues];
  const seen = new Map<string, number>();
  for (const entry of entries) {
    const built = buildMetricRow(entry.input, entry.line);
    for (const problem of built.issues) {
      issues.push({ ...problem, raw: entry.raw?.slice(0, MAX_RAW_LENGTH) ?? problem.raw });
    }
    if (!built.row) continue;
    const key = metricDimensionKey(built.row);
    const existing = seen.get(key);
    if (existing !== undefined) {
      issues.push(issue(entry.line, null, `重复记录（与第 ${existing} 行维度相同），已忽略`, entry.raw));
      continue;
    }
    seen.set(key, entry.line);
    rows.push(built.row);
  }
  return { rows, issues };
}

interface CsvRecord {
  cells: string[];
  lineNumber: number;
}

function parseCsvRecords(text: string): { records: CsvRecord[]; issues: ImportIssue[] } {
  const records: CsvRecord[] = [];
  const issues: ImportIssue[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordStart = 1;
  let touched = false;
  let quoteStart = 0;

  const pushRecord = (): void => {
    cells.push(field);
    records.push({ cells, lineNumber: recordStart });
    cells = [];
    field = '';
    touched = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (inQuotes) {
      if (char === '"') {
        if (text.charAt(index + 1) === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
        continue;
      }
      if (char === '\n') line += 1;
      field += char;
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      quoteStart = line;
      touched = true;
      continue;
    }
    if (char === ',') {
      cells.push(field);
      field = '';
      touched = true;
      continue;
    }
    if (char === '\r') continue;
    if (char === '\n') {
      pushRecord();
      line += 1;
      recordStart = line;
      continue;
    }
    field += char;
    touched = true;
  }
  if (inQuotes) {
    issues.push(issue(quoteStart, null, '双引号未闭合，行内容可能被截断', field));
  }
  if (touched || field.length > 0 || cells.length > 0) pushRecord();
  return { records, issues };
}

function parseJsonPayload(text: string): { rows: MetricRow[]; issues: ImportIssue[] } {
  const issues: ImportIssue[] = [];
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误';
    return { rows: [], issues: [issue(null, null, `JSON 解析失败：${message}`, text)] };
  }
  return rowsFromJsonPayload(payload, issues);
}

function jsonColumnValues(record: Record<string, unknown>): RowInput {
  const mapped = new Map<ColumnKey, unknown>();
  for (const [key, value] of Object.entries(record)) {
    const canonical = HEADER_MAP.get(normalizeHeader(key));
    if (canonical) mapped.set(canonical, value);
  }
  return {
    issn: mapped.get('issn'),
    issnL: mapped.get('issnL'),
    title: mapped.get('title'),
    aliases: mapped.get('aliases'),
    system: mapped.get('system'),
    metricName: mapped.get('metricName'),
    metricYear: mapped.get('metricYear'),
    publishedVersion: mapped.get('publishedVersion'),
    subject: mapped.get('subject'),
    value: mapped.get('value'),
    quartile: mapped.get('quartile'),
  };
}

/** JSON 指标数据：对象数组、`{rows: [...]}` 或 `{metrics: [...]}`。 */
export function rowsFromJsonPayload(
  payload: unknown,
  initialIssues: readonly ImportIssue[] = [],
): { rows: MetricRow[]; issues: ImportIssue[] } {
  const issues = [...initialIssues];
  let list: unknown[];
  if (Array.isArray(payload)) {
    list = payload;
  } else if (payload !== null && typeof payload === 'object') {
    const container = payload as Record<string, unknown>;
    const candidate = container.rows ?? container.metrics;
    list = Array.isArray(candidate) ? candidate : [payload];
  } else {
    return { rows: [], issues: [...issues, issue(null, null, 'JSON 顶层必须是对象或数组', null)] };
  }

  const entries: { input: RowInput; line: number; raw: string | null }[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      issues.push(issue(index + 1, null, '记录必须是对象', JSON.stringify(item).slice(0, MAX_RAW_LENGTH)));
      continue;
    }
    const record = item as Record<string, unknown>;
    entries.push({ input: jsonColumnValues(record), line: index + 1, raw: JSON.stringify(record) });
  }
  return collectRows(entries, issues);
}

function isBlank(record: CsvRecord): boolean {
  return record.cells.every((cell) => cell.trim() === '');
}

function isComment(record: CsvRecord): boolean {
  const first = record.cells[0]?.trim() ?? '';
  return first.startsWith('#');
}

function parseCsvTable(text: string): { rows: MetricRow[]; issues: ImportIssue[] } {
  const parsed = parseCsvRecords(text);
  const issues = [...parsed.issues];
  const meaningful = parsed.records.filter((record) => !isBlank(record) && !isComment(record));
  if (!meaningful.length) {
    issues.push(issue(null, null, '空表：没有表头与数据行', null));
    return { rows: [], issues };
  }
  const header = meaningful[0] as CsvRecord;
  const columns = new Map<ColumnKey, number>();
  header.cells.forEach((cell, index) => {
    const canonical = HEADER_MAP.get(normalizeHeader(cell));
    if (!canonical) return;
    if (columns.has(canonical)) {
      issues.push(issue(header.lineNumber, cell, `列重复：${cell}`, cell));
      return;
    }
    columns.set(canonical, index);
  });
  if (!columns.has('system')) {
    issues.push(issue(header.lineNumber, 'system', '缺少必需列：system（体系）', header.cells.join(',')));
  }
  if (!columns.has('issn') && !columns.has('issnL') && !columns.has('title')) {
    issues.push(issue(header.lineNumber, null, '缺少期刊标识列（ISSN / ISSN-L / 刊名至少一列）', header.cells.join(',')));
  }
  if (!columns.has('system')) return { rows: [], issues };

  const entries: { input: RowInput; line: number; raw: string | null }[] = [];
  for (const record of meaningful.slice(1)) {
    if (record.cells.length > header.cells.length) {
      issues.push(issue(record.lineNumber, null, '列数多于表头，多余列已忽略', record.cells.join(',')));
    }
    const cell = (key: ColumnKey): string | null => {
      const index = columns.get(key);
      if (index === undefined) return null;
      return record.cells[index] ?? null;
    };
    entries.push({
      input: {
        issn: cell('issn'),
        issnL: cell('issnL'),
        title: cell('title'),
        aliases: cell('aliases'),
        system: cell('system'),
        metricName: cell('metricName'),
        metricYear: cell('metricYear'),
        publishedVersion: cell('publishedVersion'),
        subject: cell('subject'),
        value: cell('value'),
        quartile: cell('quartile'),
      },
      line: record.lineNumber,
      raw: record.cells.join(','),
    });
  }
  return collectRows(entries, issues);
}

function detectFormat(text: string): TableFormat {
  const first = text.trimStart().charAt(0);
  return first === '[' || first === '{' ? 'json' : 'csv';
}

export function parseMetricsTable(
  text: string,
  options: { format?: TableFormat | 'auto' } = {},
): MetricsTable {
  const content = text.replace(/^\uFEFF/, '');
  const format = options.format && options.format !== 'auto' ? options.format : detectFormat(content);
  const parsed = format === 'json' ? parseJsonPayload(content) : parseCsvTable(content);
  return { rows: parsed.rows, issues: parsed.issues, format };
}

/** 内容哈希只用于判断文件是否变化，不是安全哈希。 */
export function hashTableContent(content: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 由指标表构造可保存到 prefs 的快照元数据；表体不放 prefs。 */
export function createTableSnapshotMetadata(
  path: string,
  content: string,
  importedAt: string,
  rowCount: number,
): TableSnapshotMetadata {
  if (!path.trim()) throw new TypeError('本地指标表路径不能为空');
  if (!ISO_DATETIME.test(importedAt) || !Number.isFinite(Date.parse(importedAt))) {
    throw new TypeError(`导入时间必须是 ISO 8601 时间: ${importedAt}`);
  }
  if (!Number.isInteger(rowCount) || rowCount < 0) throw new TypeError('rowCount 必须是非负整数');
  return { path: path.trim(), importedAt, contentHash: hashTableContent(content), rowCount };
}

/** 校验 prefs 中的快照元数据；返回问题清单。 */
export function validateTableSnapshotMetadata(value: unknown): string[] {
  const issues: string[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return ['快照元数据必须是对象'];
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(TABLE_SNAPSHOT_KEYS as readonly string[]).includes(key)) issues.push(`未知字段：${key}`);
  }
  if (typeof record.path !== 'string' || !record.path.trim()) issues.push('path 不能为空');
  if (typeof record.importedAt !== 'string' || !ISO_DATETIME.test(record.importedAt) || !Number.isFinite(Date.parse(record.importedAt))) {
    issues.push('importedAt 必须是 ISO 8601 日期时间');
  }
  if (typeof record.contentHash !== 'string' || !/^[0-9a-f]{8,}$/.test(record.contentHash)) {
    issues.push('contentHash 必须是十六进制字符串');
  }
  if (typeof record.rowCount !== 'number' || !Number.isInteger(record.rowCount) || record.rowCount < 0) {
    issues.push('rowCount 必须是非负整数');
  }
  return issues;
}
