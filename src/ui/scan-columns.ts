import type { WorkAffiliation } from '../contracts/affiliation.js';
import type { JournalMetric, MetricSystem } from '../contracts/metrics.js';
import { columnEnabled, type FieldSelection } from './types.js';
export function wantedMetricSystems(fields: FieldSelection): MetricSystem[] {
  const systems: MetricSystem[] = [];
  if (columnEnabled(fields, 'impactFactor')) systems.push('jif');
  if (columnEnabled(fields, 'quartile')) systems.push('cas_major', 'cas_minor', 'jcr_quartile');
  if (columnEnabled(fields, 'top') && !systems.includes('cas_major')) systems.push('cas_major');
  return systems;
}
export function selectedMetrics(metrics: readonly JournalMetric[], fields: FieldSelection): JournalMetric[] {
  if (!fields.columns) return [...metrics];
  const top = columnEnabled(fields, 'top'), quartile = columnEnabled(fields, 'quartile'), impact = columnEnabled(fields, 'impactFactor');
  return metrics.flatMap(metric => {
    const keep = metric.system === 'jif' ? impact : ['cas_major', 'cas_minor', 'jcr_quartile'].includes(metric.system) ? quartile : false;
    if (keep) return [{ ...metric, topJournal: top ? metric.topJournal : null }];
    if (top && metric.topJournal !== null) return [{ ...metric, system: 'other' as const, metricName: 'Top', value: null, quartile: null }];
    return [];
  });
}
export function selectedAffiliation(found: WorkAffiliation, current: WorkAffiliation | null, fields: FieldSelection): WorkAffiliation {
  if (!fields.columns) return found;
  const hasCountry = Boolean(current?.countries.length || current?.institutions.some(r => r.countryCode || r.countryName));
  const country = columnEnabled(fields, 'country') && !hasCountry;
  const addInstitutions = columnEnabled(fields, 'institution') && !current?.institutions.length;
  const institutions = addInstitutions ? found.institutions.map(r => ({ ...r, countryCode: country ? r.countryCode : null, countryName: country ? r.countryName : null }))
    : (current?.institutions ?? []).map(old => {
      const incoming = found.institutions.find(r => r.institutionName.trim().toLowerCase() === old.institutionName.trim().toLowerCase());
      return country && incoming ? { ...old, countryCode: old.countryCode || incoming.countryCode, countryName: old.countryName || incoming.countryName } : old;
    });
  const countries = country ? [...new Set([...found.countries, ...found.institutions.flatMap(r => r.countryCode ? [r.countryCode] : r.countryName ? [r.countryName] : [])])] : current?.countries ?? [];
  return { ...found, institutions: !addInstitutions && country ? [] : institutions, countries };
}
