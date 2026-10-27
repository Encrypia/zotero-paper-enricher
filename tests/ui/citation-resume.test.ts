import assert from 'node:assert/strict';
import test from 'node:test';
import { setup,seedItem } from '../modules/storage/helpers.js';
import { createCitationsService } from '../../src/modules/citations/service.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createFieldSelection } from '../../src/ui/types.js';
import { createMockServices,fixtureItemRef } from '../../src/contracts/mocks/index.js';
import { CONTRACTS_VERSION } from '../../src/contracts/version.js';
import { createStubProvider,createFakeHttp,settingsStore,edgeFor,otherIdentity,emptyPage } from '../modules/citations/helpers.js';
import { ProviderFailureError } from '../../src/core/failure.js';
import { citationError } from '../../src/modules/citations/errors.js';
import { statusLine } from '../../src/ui/scan-state.js';

test('补充缺失会续抓已有总次数的清单；停止落盘，下一次继续，只抓勾选方向',async()=>{
  const fixture=setup();const ref=fixtureItemRef({libraryId:1,itemKey:'ITEM0001'});
  const identity=(await fixture.identity.resolve(ref,fixture.ctx)).value!;
  await fixture.storage.writeCitationGraph({identity,direction:'citations',edges:[edgeFor(identity,'citations',otherIdentity('10.9000/p0'),'openalex')],counts:[{provider:'openalex',count:3,fetchedAt:fixture.ctx.now()}],coverage:[{provider:'openalex',cursor:'1',fetched:1,exhausted:false,truncatedReason:'old cap'}],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  await fixture.storage.writeCitationGraph({identity,direction:'references',edges:[],counts:[{provider:'openalex',count:0,fetchedAt:fixture.ctx.now()}],coverage:[],schemaVersion:CONTRACTS_VERSION},fixture.ctx);
  const settings=settingsStore([{id:'openalex'}]);
  let controller:ReturnType<typeof createScanController>;let stopped=false;
  const provider=createStubProvider({id:'openalex',pages(request){
    assert.equal(request.direction,'citations');
    if(request.cursor==='2'&&!stopped){stopped=true;controller.cancel();throw Error('aborted');}
    const n=Number(request.cursor??0);
    return {...emptyPage(),edges:[edgeFor(identity,'citations',otherIdentity(`10.9000/p${n}`),'openalex')],nextCursor:n<2?String(n+1):null,exhausted:n>=2,reportedCount:3};
  }});
  const {services}=createMockServices();services.storage=fixture.storage;services.identity=fixture.identity;
  services.settings.readModule=settings.readModule;
  services.citations=createCitationsService({storage:fixture.storage,settings,providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  services.citations.statistics=async()=>{throw Error('已有总数，无需重新查询统计');};
  controller=createScanController({services,initialScope:{mode:'selected_items',items:[ref],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,columns:{citing:true,referenced:false}})});
  await controller.fillGaps();
  assert.equal((await fixture.storage.readCitationGraph(identity,'citations',fixture.ctx)).value?.coverage[0]?.cursor,'2');
  const calls=provider.pageRequests.length;
  await controller.fillGaps();
  const saved=(await fixture.storage.readCitationGraph(identity,'citations',fixture.ctx)).value!;
  assert.equal(provider.pageRequests[calls]?.cursor,'2');
  assert.equal(saved.edges.length,3);assert.equal(saved.counts[0]?.count,3);
  assert.equal(saved.coverage[0]?.exhausted,true);
  const finished=provider.pageRequests.length;
  await controller.fillGaps();
  assert.equal(provider.pageRequests.length,finished);
});

test('所有所选引文接口停用后停止剩余批次并明确提示稍后再试',async()=>{
  const fixture=setup({items:[seedItem(),seedItem({itemKey:'ITEM0002',fields:{DOI:'10.9000/second'}})]});
  const {services}=createMockServices();services.storage=fixture.storage;services.identity=fixture.identity;
  const settings=settingsStore([{id:'openalex'}]);services.settings.readModule=settings.readModule;
  const provider=createStubProvider({id:'openalex',pages(){throw new ProviderFailureError(citationError('rate_limited','HTTP429','openalex',429));}});
  services.citations=createCitationsService({storage:fixture.storage,settings,providers:[provider],http:createFakeHttp(()=>({body:{}})).client});
  const controller=createScanController({services,initialScope:{mode:'selected_items',items:[fixtureItemRef({itemKey:'ITEM0001'}),fixtureItemRef({itemKey:'ITEM0002'})],collection:null},initialFields:createFieldSelection({abstract:false,fulltext:false,metrics:false,affiliation:false,columns:{citing:true,referenced:false}})});
  await controller.fillGaps();
  assert.equal(provider.pageRequests.length,1);
  assert.match(statusLine(controller.state),/所有可用引文接口.*隔一会再尝试抓取/);
  assert.equal(controller.state.summary?.pending,1);
});
