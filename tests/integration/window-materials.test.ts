import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeZotero } from './helpers/fake-runtime.js';
import { createMockServices, fixtureItemRef, fixtureMaterial, fixtureLocatedText, fixtureProvenance } from '../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../src/contracts/mocks/job-context.js';
import { createKeywordIndex } from '../../src/contracts/keywords.js';
import { succeeded, partial } from '../../src/contracts/results.js';
import { inspectLocalItem } from '../../src/app/local-item-facts.js';
import { collectLocalMaterials, toAiWindowItems } from '../../src/app/material.js';
import { recommendationSeeds } from '../../src/app/recommend-seeds.js';
import { buildKeywordAiRequest } from '../../src/modules/keywords/index.js';
import { resolveNoteMaterial } from '../../src/modules/notes/material.js';
const p=fixtureProvenance(),ctx=createMockJobContext();

test('标识待复核或解析失败时仍显示本地标题，不把内部键当成完整标题', async () => {
  const mock=createMockServices(),identity=fixtureMaterial().identity;
  mock.services.identity.resolve=async()=>partial(identity,p,'标识冲突，需人工复核');
  const options={services:mock.services,includeFulltext:false,inspectItem:async()=>({itemType:'journalArticle',hasFulltext:false,title:'Local real title'}),pdfText:{readFirstPages:async()=>{throw Error('No PDF reads')}}};
  const entries=await collectLocalMaterials([fixtureItemRef()],ctx,options);
  assert.equal(entries[0]!.label,'Local real title');assert.equal(entries[0]!.material,null);assert.match(entries[0]!.notes[0]!,/人工复核/);
});

test('页数只读 fulltextItems.total 元数据，不抽取 PDF，不把已索引页数当总页数', async () => {
  const zotero=createFakeZotero({items:[{key:'PAPER',itemType:'journalArticle',attachments:[{key:'PDF',contentType:'application/pdf',fileExists:true}]}]});
  const ref=fixtureItemRef({itemKey:'PAPER'});let extractions=0;
  zotero.PDFWorker={getFullText:async()=>{extractions++;throw new Error('PDF extraction forbidden')}};
  zotero.Fulltext={getPages:async()=>({total:12,indexedPages:3})};
  const mock=createMockServices();
  const entries=await collectLocalMaterials([ref],ctx,{services:mock.services,includeFulltext:false,inspectItem:item=>inspectLocalItem(zotero,item),pdfText:{readFirstPages:async()=>{extractions++;throw new Error('forbidden')}}});
  assert.equal(entries[0]!.fulltextPages,12);assert.equal(toAiWindowItems(entries)[0]!.fulltextPages,12);
  zotero.Fulltext={getPages:async()=>({indexedPages:3})};assert.equal((await inspectLocalItem(zotero,ref)).fulltextPages,null);
  assert.equal(extractions,0);
});

test('标题随摘要或显式全文送入简记和标签，摘要模式不夹带正文', () => {
  const material=fixtureMaterial({abstractText:'ABSTRACT_BODY',locatedText:fixtureLocatedText(2)});
  const title=material.identity.title!;
  const abstract=resolveNoteMaterial(material,false)!;
  assert.ok(abstract.materials.some(m=>m.text.includes(title)&&m.text.includes('ABSTRACT_BODY')));
  assert.ok(abstract.materials.every(m=>m.kind==='abstract'));
  const full=resolveNoteMaterial(material,true)!;assert.ok(full.materials.filter(m=>m.kind==='fulltext').every(m=>m.text.includes(title)));
  const keywords=buildKeywordAiRequest(material,null)!;assert.equal(keywords.materials[0]!.kind,'fulltext');assert.equal(keywords.materials[0]!.materialId,'fulltext');assert.ok(keywords.materials[0]!.text.includes(title));assert.ok(!keywords.materials[0]!.text.includes('ABSTRACT_BODY'));
});

test('推荐种子用缓存关系总数及去重关键词；没有摘要也能显示已有引文数据', async () => {
  const mock=createMockServices();const material=fixtureMaterial();const item=fixtureItemRef();
  mock.services.storage.readCitationGraph=async(identity,direction)=>succeeded({identity,direction,edges:[],counts:[{provider:'cached',count:direction==='references'?0:37,fetchedAt:ctx.now()}],coverage:[],schemaVersion:'1.0.0'},p);
  const index=createKeywordIndex({topics:[{term:'SERS',normalized:'sers',source:'model',language:null,evidenceRefs:[]},{term:'sers',normalized:'sers',source:'model',language:null,evidenceRefs:[]}],provenance:p});
  mock.services.storage.keywords={readItemIndex:async()=>succeeded(index,p)} as never;
  const seeds=await recommendationSeeds([{item,label:'Title',identity:material.identity,abstractCharacters:0,material:null,notes:[]}],mock.services,ctx);
  assert.equal(seeds[0]!.abstractCharacters,0);assert.equal(seeds[0]!.referencesCount,0);assert.equal(seeds[0]!.citationsCount,37);assert.equal(seeds[0]!.keywordCount,1);
  assert.equal(mock.recorder.countOf('citations','statistics'),0);assert.equal(mock.recorder.countOf('ai','previewMaterials'),0);
});
