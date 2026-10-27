import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMockServices, fixtureItemRef, fixtureProvenance, fixtureMaterial } from '../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createJournalIdentity, createWorkIdentity } from '../../src/contracts/identity.js';
import { createWorkAffiliation } from '../../src/contracts/affiliation.js';
import type { JournalMetric } from '../../src/contracts/metrics.js';
import { succeeded } from '../../src/contracts/results.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { columnEnabled, SCAN_COLUMNS } from '../../src/ui/types.js';
import { renderCountryCell } from '../../src/ui/display.js';
const p = fixtureProvenance();
const journal = createJournalIdentity({ title: 'Example Journal', issn: '0000-0000' });
const metric = (system: JournalMetric['system'], extra: Partial<JournalMetric> = {}): JournalMetric => ({journal,system,metricName:system,metricYear:2025,publishedVersion:'test',subject:null,value:null,quartile:null,topJournal:null,provenance:p,matchEvidence:{matchedBy:'issn',confidence:1,matchedValue:journal.issn},uncertain:false,...extra});

test('表头每列可独立关闭；取消引用不影响参考文献，取消 IF 不影响分区', () => {
  const mock=createMockServices(); const controller=createScanController({services:mock.services});
  controller.toggleColumn('citing',false); controller.toggleColumn('impactFactor',false);
  assert.equal(columnEnabled(controller.state.fields,'citing'),false);
  assert.equal(columnEnabled(controller.state.fields,'referenced'),true);
  assert.equal(columnEnabled(controller.state.fields,'impactFactor'),false);
  assert.equal(columnEnabled(controller.state.fields,'quartile'),true);
  for(const def of SCAN_COLUMNS)controller.toggleColumn(def.key,false);
  controller.toggleColumn('country',true);
  assert.equal(columnEnabled(controller.state.fields,'country'),true);
  assert.equal(columnEnabled(controller.state.fields,'institution'),false);
  controller.dispose();
});

test('只勾 IF 时仅请求 JIF，保存时不写回来源附带的未勾分区与 Top', async () => {
  const mock=createMockServices(); const item=fixtureItemRef();const identity=createWorkIdentity({...fixtureMaterial().identity,journal});
  const saved: JournalMetric[][]=[]; const requests:unknown[]=[];
  mock.services.identity.resolve=async()=>succeeded(identity,p);
  mock.services.identity.resolveJournal=async()=>succeeded(journal,p);
  mock.services.metrics.lookupJournal=async(_j,_y,_ctx,query)=>{requests.push(query?.systems);return succeeded([metric('jif',{value:7,topJournal:true}),metric('cas_major',{quartile:'1区',topJournal:true})],p);};
  mock.services.storage.metrics={readMetrics:async()=>succeeded([],p)} as never;
  mock.services.storage.writeMetrics=async value=>{saved.push([...value.metrics]);return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},p);};
  const controller=createScanController({services:mock.services,createContext:(jobId,signal,reportProgress)=>createMockJobContext({jobId,signal,reportProgress})});
  controller.setScope({mode:'selected_items',items:[item],collection:null});
  for(const def of SCAN_COLUMNS)controller.toggleColumn(def.key,false);
  controller.toggleColumn('impactFactor',true);
  await controller.refreshLocal();await controller.fillGaps();
  assert.deepEqual(requests,[['jif']]);assert.equal(saved.length,1);
  assert.deepEqual(saved[0]!.map(m=>[m.system,m.value,m.quartile,m.topJournal]),[['jif',7,null,null]]);
  assert.equal(mock.recorder.countOf('abstract','findAbstract'),0);
  assert.equal(mock.recorder.countOf('fulltext','findFulltext'),0);
  assert.equal(mock.recorder.countOf('affiliation','findAffiliation'),0);
  controller.dispose();
});

test('只勾国家时保存在独立国家集合，不顺带新增机构', async () => {
  const mock=createMockServices();const item=fixtureItemRef(),identity=fixtureMaterial().identity;
  mock.services.identity.resolve=async()=>succeeded(identity,p);
  mock.services.affiliation.findAffiliation=async()=>succeeded(createWorkAffiliation({institutions:[{institutionName:'University',countryCode:'US',countryName:'United States',rorId:null,rawText:null,isCorresponding:null,provenance:p}],countries:['US']}),p);
  let stored=createWorkAffiliation();
  mock.services.storage.affiliations={readAffiliation:async()=>succeeded(stored,p),writeAffiliation:async(_i,value)=>{stored=value;return succeeded({status:'written',writtenFields:[],reason:null,conflictPreview:null,undoToken:null},p);}};
  const controller=createScanController({services:mock.services,createContext:(jobId,signal,reportProgress)=>createMockJobContext({jobId,signal,reportProgress})});
  controller.setScope({mode:'selected_items',items:[item],collection:null});
  for(const def of SCAN_COLUMNS)controller.toggleColumn(def.key,false);
  controller.toggleColumn('country',true);
  await controller.refreshLocal();await controller.fillGaps();
  assert.deepEqual(stored.institutions,[]);assert.deepEqual(stored.countries,['US']);
  assert.equal(renderCountryCell(stored.institutions,stored.countries).tone,'value');
  controller.dispose();
});
