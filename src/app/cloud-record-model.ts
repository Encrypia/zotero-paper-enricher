import type { StoredRecordEnvelope } from '../modules/storage/index.js';

export const SYNC_RECORD_KINDS = ['ai_note', 'keyword_index', 'citations', 'metrics'] as const;
const fields = new Set(('item libraryId itemKey variants variant note editedAt oneLine problem method keyFindings limitations readingValue unknownFields evidenceRefs abstractOnly authorClaims aiInterpretation model promptVersion materialHash generatedAt coverage schemaVersion topics methods tasks objects datasets metrics conclusions term normalized language source taxonomyVersion builtAt provenance provider sourceUrl fetchedAt identity direction edges counts citingWork citedWork unresolved unresolvedLabel count cursor fetched exhausted truncatedReason doi pmid arxivId openAlexId semanticScholarId journal title authors year matchedBy matchConfidence issn issnL aliases journalKey system metricName metricYear publishedVersion subject value quartile topJournal matchEvidence uncertain matchedIssn matchedTitle matchedValue confidence basis').split(' '));
for(const key of ['format','doiList','unpositionedDois','referenceOrderConfirmed','referenceNumber','referenceDoiList'])fields.add(key);
export const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
function bad(): never { throw new Error('云同步记录格式无效，已停止处理'); }
/** Only persisted plugin record fields; no credentials, job inputs, PDF fragments or raw response fields. */
export function cleanRecordTree(value: unknown, depth = 0): unknown {
  if (depth > 24) return bad();
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) bad(); return value; }
  if (typeof value === 'string') {
    if (value.length > 2 * 1024 * 1024) bad();
    if (/^https?:\/\//i.test(value)) {
      let url: URL; try { url = new URL(value); } catch { return null; }
      url.username = ''; url.password = '';
      for (const key of [...url.searchParams.keys()]) if (/key|token|password|secret|auth|signature|credential/i.test(key)) url.searchParams.delete(key);
      return url.href;
    }
    return value;
  }
  if (Array.isArray(value)) { if (value.length > 250000) bad(); return value.map(entry => cleanRecordTree(entry, depth + 1)); }
  if (!object(value)) return bad();
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields.has(key)).map(([key, entry]) => [key, cleanRecordTree(entry, depth + 1)]));
}
export function recordSnapshotKey(kind: string, key: string): string { return `record:${kind}:${encodeURIComponent(key)}`; }
export function validateCloudRecord(input: unknown): StoredRecordEnvelope {
  if (!object(input) || !SYNC_RECORD_KINDS.includes(input.kind as typeof SYNC_RECORD_KINDS[number]) || typeof input.key !== 'string' || input.key.length > 8192 || !input.key || typeof input.schemaVersion !== 'string' || !/^1\./.test(input.schemaVersion) || typeof input.updatedAt !== 'string' || !Number.isFinite(Date.parse(input.updatedAt)) || !object(input.payload)) bad();
  const p = cleanRecordTree(input.payload) as Record<string, unknown>;
  if (['ai_note','keyword_index'].includes(String(input.kind)) && !/^(user|group):[1-9]\d*\/[A-Za-z0-9]{1,32}$/.test(input.key)) bad();
  if (input.kind === 'ai_note' && (!object(p.item) || !Array.isArray(p.variants) || !p.variants.every(v => object(v) && (object(v.note) || typeof v.model === 'string')))) bad();
  if (input.kind === 'ai_note' && object(p.item) && input.key !== `${p.item.libraryId}/${p.item.itemKey}`) bad();
  if (input.kind === 'keyword_index' && !['topics','methods','tasks','objects','datasets','metrics','conclusions'].every(group => Array.isArray(p[group]) && (p[group] as unknown[]).every(t => object(t) && typeof t.term === 'string' && typeof t.normalized === 'string'))) bad();
  if (input.kind === 'citations' && (!object(p.identity) || !['references','citations'].includes(String(p.direction)) || (p.format==='doi-list-v1' ? !Array.isArray(p.doiList)||!p.doiList.every(value=>value===null||typeof value==='string'&&/^10\.\d{4,9}\/\S+$/.test(value)) : !Array.isArray(p.edges)||!p.edges.every(e=>object(e)&&object(e.citingWork)&&object(e.citedWork)&&object(e.provenance))) || !Array.isArray(p.coverage) || !Array.isArray(p.counts))) bad();
  if (input.kind === 'citations' && (!(p.counts as unknown[]).every(c => object(c) && typeof c.provider === 'string' && (c.count === null || Number.isInteger(c.count) && Number(c.count) >= 0) && typeof c.fetchedAt === 'string') || !(p.coverage as unknown[]).every(c => object(c) && typeof c.provider === 'string' && Number.isInteger(c.fetched) && Number(c.fetched) >= 0 && typeof c.exhausted === 'boolean' && (c.cursor === null || typeof c.cursor === 'string')))) bad();
  if (input.kind === 'metrics' && (typeof p.journalKey !== 'string' || !Array.isArray(p.metrics) || !p.metrics.every(m => object(m) && typeof m.system === 'string' && object(m.journal) && object(m.provenance)))) bad();
  const checkRefs = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(checkRefs); return; }
    if (!object(value)) return;
    if ('libraryId' in value && (typeof value.libraryId !== 'string' || !/^(user|group):[1-9]\d*$/.test(value.libraryId) || typeof value.itemKey !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(value.itemKey))) bad();
    Object.values(value).forEach(checkRefs);
  };
  checkRefs(p);
  return { kind: input.kind as StoredRecordEnvelope['kind'], key: input.key, schemaVersion: input.schemaVersion, updatedAt: input.updatedAt, payload: p };
}
/** Content address for conflict archives; a collision is checked before accepting an archive. */
export function archiveKey(key: string, value: unknown): string {
  const text = key + ':' + canonical(value); let a = 2166136261, b = 3335557771;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 16777619); b = Math.imul(b ^ text.charCodeAt(i), 2246822519); }
  return `archive:${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${text.length}`;
}
function elementKey(value: unknown, field: string): string {
  if (!object(value)) return canonical(value);
  if (typeof value.normalized === 'string') return value.normalized;
  if (field === 'variants') {
    const note = object(value.note) ? value.note : value;
    return canonical([value.variant ?? 'ai_generated', note.model, note.promptVersion, note.materialHash, value.variant === 'user_edited' ? value.editedAt : null]);
  }
  if (field === 'edges') {
    const identity = (v: unknown) => { const w = v as Record<string, unknown>; return w.doi ?? w.pmid ?? w.arxivId ?? w.openAlexId ?? w.semanticScholarId ?? canonical([w.title, w.year]); };
    return canonical([identity(value.citingWork), identity(value.citedWork), (value.provenance as Record<string, unknown>)?.provider]);
  }
  if (field === 'metrics') return canonical([value.system, value.metricName, value.subject, value.metricYear]);
  if (['counts','coverage'].includes(field)) return String(value.provider);
  return canonical(value);
}
/** Three-way recursive merge: disjoint fields and set members combine; conflicting leaves retain a complete archived alternative. */
export function mergeRecordValues(base: unknown, local: unknown, remote: unknown, preferLocal: boolean, conflicted: { value: boolean }, field = ''): unknown {
  if (canonical(local) === canonical(remote)) return local;
  if (canonical(local) === canonical(base)) return remote;
  if (canonical(remote) === canonical(base)) return local;
  if (object(local) && object(remote) && (base === undefined || object(base))) {
    const stamp = (entry: Record<string, unknown>) => String(entry.fetchedAt ?? entry.editedAt ?? entry.generatedAt ?? (object(entry.provenance) ? entry.provenance.fetchedAt : '') ?? '');
    if (stamp(local) !== stamp(remote)) preferLocal = stamp(local) > stamp(remote);
    if ('exhausted' in local && 'exhausted' in remote && 'fetched' in local && 'fetched' in remote) {
      conflicted.value = true;
      if (local.exhausted !== remote.exhausted) return local.exhausted === true ? local : remote;
      if (local.fetched !== remote.fetched) return Number(local.fetched) > Number(remote.fetched) ? local : remote;
      return preferLocal ? local : remote;
    }
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of new Set([...Object.keys(base ?? {}), ...Object.keys(local), ...Object.keys(remote)])) {
      const value = key==='doiList'&&local.direction==='citations'&&Array.isArray(local[key])&&Array.isArray(remote[key]) ? [...new Set([...local[key],...remote[key]])] : mergeRecordValues(object(base) ? base[key] : undefined, local[key], remote[key], preferLocal, conflicted, key);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (Array.isArray(local) && Array.isArray(remote) && (base === undefined || Array.isArray(base))) {
    if(field==='doiList'||field==='referenceDoiList')return Array.from({length:Math.max(local.length,remote.length)},(_,index)=>mergeRecordValues(Array.isArray(base)?base[index]:undefined,local[index],remote[index],preferLocal,conflicted,field)??null);
    const keyed = (values: unknown[]) => Object.fromEntries(values.map(value => [elementKey(value, field), value]));
    const merged = mergeRecordValues(keyed((base as unknown[] | undefined) ?? []), keyed(local), keyed(remote), preferLocal, conflicted);
    return Object.entries(merged as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
  }
  conflicted.value = true;
  return preferLocal ? local : remote;
}
