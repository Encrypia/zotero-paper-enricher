import type { JournalIdentity } from '../../../src/contracts/identity.js';
import { createJournalIdentity } from '../../../src/contracts/identity.js';
import type { JournalMetric } from '../../../src/contracts/metrics.js';
import { createMockJobContext, fixtureProvenance, type MockJobContext } from '../../../src/contracts/mocks/index.js';

export const TEST_ISSN = '1234-5679';
export const TEST_ISSN_L = '1234-5679';
export const TEST_TITLE = 'Example Journal of Testing';
export const TEST_ALIAS = 'Example J Test';

export function journalQuery(patch: Partial<JournalIdentity> = {}): JournalIdentity {
  return createJournalIdentity({
    issn: TEST_ISSN,
    issnL: TEST_ISSN_L,
    title: TEST_TITLE,
    aliases: [TEST_ALIAS],
    ...patch,
  });
}

export function testContext(): MockJobContext {
  return createMockJobContext();
}

/** 同一期刊：多年份、多体系、同体系多学科。 */
export const SAMPLE_CSV = [
  'ISSN,ISSN-L,刊名,别名,体系,指标名称,年份,发布版本,学科,数值,分区',
  '1234-5679,1234-5679,Example Journal of Testing,Example J Test,JIF,JIF,2022,JCR 2022,,5.0,',
  '1234-5679,1234-5679,Example Journal of Testing,Example J Test,JIF,JIF,2023,JCR 2023,,6.1,',
  '1234-5679,1234-5679,Example Journal of Testing,Example J Test,CAS_MAJOR,中科院大类分区,2023,CAS 2023,工程技术,,1区',
  '1234-5679,1234-5679,Example Journal of Testing,Example J Test,CAS_MAJOR,中科院大类分区,2023,CAS 2023,材料科学,,2区',
  '1234-5679,1234-5679,Example Journal of Testing,Example J Test,CAS_MINOR,中科院小类分区,2023,CAS 2023,材料科学,,2区',
  '1234-5679,1234-5679,Example Journal of Testing,Example J Test,JCR,JCR 分区,2023,JCR 2023,工程,,Q1',
].join('\n');

export const UNKNOWN_YEAR_CSV = [
  'ISSN,刊名,体系,年份,数值',
  '1234-5679,Example Journal of Testing,JIF,,7.5',
  '1234-5679,Example Journal of Testing,JIF,2023,6.1',
].join('\n');

export const MISSING_VALUE_CSV = [
  'ISSN,刊名,体系,年份,发布版本,数值,分区',
  '1234-5679,Example Journal of Testing,JIF,2023,JCR 2023,,',
  '1234-5679,Example Journal of Testing,CAS_MAJOR,2023,CAS 2023,,1区',
].join('\n');

export const SAME_NAME_CSV = [
  'ISSN,刊名,体系,年份,数值,分区',
  '0028-0836,Nature,JIF,2023,50.5,',
].join('\n');

export const AMBIGUOUS_TITLE_CSV = [
  'ISSN,刊名,体系,年份,数值,分区',
  '0028-0836,Same Name,JIF,2023,1,',
  '0036-8075,Same Name,JIF,2023,2,',
].join('\n');

export const RENAMED_CSV = [
  'ISSN,刊名,别名,体系,年份,数值,分区',
  '1234-5679,Old Journal Name,New Journal Name,CAS_MAJOR,2023,,1区',
].join('\n');

export function metricOf(patch: Partial<JournalMetric> & Pick<JournalMetric, 'system'>): JournalMetric {
  const base: JournalMetric = {
    journal: journalQuery(),
    system: 'other',
    metricName: patch.system,
    metricYear: 2023,
    publishedVersion: null,
    subject: null,
    value: null,
    quartile: null,
    topJournal: null,
    provenance: fixtureProvenance({ provider: 'test' }),
    matchEvidence: { matchedBy: 'issn', confidence: 0.95, matchedValue: TEST_ISSN },
    uncertain: false,
  };
  return { ...base, ...patch, metricName: patch.metricName ?? base.metricName };
}
