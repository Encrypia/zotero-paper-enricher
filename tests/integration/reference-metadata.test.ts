import test from 'node:test';import assert from 'node:assert/strict';
import {createReferenceMetadataReader} from '../../src/app/adapters/reference-metadata.js';
import {createMockJobContext} from '../../src/contracts/mocks/index.js';
import type {RuntimeZotero} from '../../src/app/runtime.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
function fixture(options:{local?:Record<string,string>;external?:Record<string,string>;fail?:boolean}={}){
 let requests=0,searches=0;const translations:unknown[]=[];
 class Search{libraryID=0;addCondition(field:string,op:string,value:string){assert.equal(field,'DOI');assert.equal(op,'is');assert.equal(value,'10.1000/a')}async search(){searches++;return options.local?[1]:[]}}
 class Translation{setIdentifier(value:{DOI:string}){assert.equal(value.DOI,'10.1000/a')}async getTranslators(){requests++;if(options.fail)throw Error('offline');return [{}]}setTranslator(){}async translate(value:unknown){translations.push(value);return [options.external??{DOI:'10.1000/a',title:'External title',date:'2024-06',publicationTitle:'External Journal'}]}}
 const zotero={Search,Items:{getAsync:async()=>({deleted:false,isRegularItem:()=>true,getField:(name:string)=>options.local?.[name]??''})},Translate:{Search:Translation}}as unknown as RuntimeZotero;
 const prefs=createMemoryPrefAccess();return{zotero,prefs,read:createReferenceMetadataReader(zotero,prefs),ctx:createMockJobContext(),requests:()=>requests,searches:()=>searches,translations};
}
test('优先读取库内同DOI标题、年份、期刊，缓存命中不再次查询或导入',async()=>{
 const f=fixture({local:{DOI:'https://doi.org/10.1000/A',title:'Library title',date:'1669',publicationTitle:'Library Journal'}});
 const expected={title:'Library title',year:1669,journal:'Library Journal'};
 assert.deepEqual(await f.read('10.1000/A',1,f.ctx),expected);assert.deepEqual(await f.read('10.1000/a',1,f.ctx),expected);assert.equal(f.searches(),1);assert.equal(f.requests(),0);
});
test('库内缺少数据按DOI无保存检索，保持库内标题并补齐年份和期刊',async()=>{
 const f=fixture({local:{DOI:'10.1000/a',title:'Library title'}});
 assert.deepEqual(await f.read('10.1000/a',1,f.ctx,undefined,{remote:true}),{title:'Library title',year:2024,journal:'External Journal'});assert.deepEqual(f.translations,[{libraryID:false,saveAttachments:false}]);assert.equal(f.requests(),1);
});
test('来源DOI不符拒绝使用标题，失败/缺失保持未知且不污染后续缓存',async()=>{
 const f=fixture({external:{DOI:'10.1000/b',title:'Wrong title',date:'2020',publicationTitle:'Wrong Journal'}});
 assert.deepEqual(await f.read('10.1000/a',1,f.ctx,undefined,{remote:true}),{title:null,year:null,journal:null});await f.read('10.1000/a',1,f.ctx,undefined,{remote:true});assert.equal(f.requests(),2);
 const offline=fixture({fail:true});assert.deepEqual(await offline.read('10.1000/a',1,offline.ctx,{title:'Existing title',year:null,journal:null},{remote:true}),{title:'Existing title',year:null,journal:null});
});
test('引文已有完整显示身份时不请求；不同文库的缓存保持隔离',async()=>{
 const f=fixture();assert.deepEqual(await f.read('10.1000/a',1,f.ctx,{title:'Seed',year:2021,journal:'Seed Journal'}),{title:'Seed',year:2021,journal:'Seed Journal'});assert.equal(f.searches(),0);assert.equal(f.requests(),0);
 await f.read('10.1000/a',1,f.ctx,undefined,{remote:true});await f.read('10.1000/a',2,f.ctx,undefined,{remote:true});assert.equal(f.requests(),2);
});
test('无效DOI和已停止请求不会查询本地或外部',async()=>{
 const f=fixture();await assert.rejects(f.read('bad',1,f.ctx));f.ctx.cancel();await assert.rejects(f.read('10.1000/a',1,f.ctx));assert.equal(f.searches(),0);assert.equal(f.requests(),0);
});

test('默认仅显示已有本地信息，勾选字段显式查询后独立缓存',async()=>{
 const f=fixture({local:{DOI:'10.1000/a',title:'Library title'}});
 assert.deepEqual(await f.read('10.1000/a',1,f.ctx),{title:'Library title',year:null,journal:null});assert.equal(f.requests(),0);
 const value=await f.read('10.1000/a',1,f.ctx,undefined,{remote:true,fields:['year']});assert.deepEqual(value,{title:'Library title',year:2024,journal:null});f.read.flush();
 const next=createReferenceMetadataReader(f.zotero,f.prefs);assert.deepEqual(await next('10.1000/a',1,f.ctx),value);assert.equal(f.requests(),1);
});
