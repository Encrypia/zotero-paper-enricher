import assert from 'node:assert/strict';
import test from 'node:test';
import {createConnectorHandoff} from '../../src/app/adapters/connector-handoff.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createFakeZotero,FakeItem} from './helpers/fake-runtime.js';
import type {RuntimeMainWindow} from '../../src/app/runtime.js';
type Request={data:unknown;headers:Record<string,string>;searchParams?:{get(key:string):string|null}};
function setup(doi='10.1016/example'){
 const z=createFakeZotero({items:[{key:'PARENT',fields:{DOI:doi,title:'The target paper'},tags:['keep-me']}]}),parent=z.items[0]!;
 parent.collectionIds.add(7);const prefs=createMemoryPrefAccess(),files=new Map<string,Uint8Array>();let nativeCalls=0,indexCalls=0,imports=0,confirmCalls=0,accepted=false;
 const sessionMap=new Map<string,Record<string,unknown>>();
 const endpoints=Object.fromEntries(['saveItems','saveAttachment','saveStandaloneAttachment','saveSnapshot','saveSingleFile','hasAttachmentResolvers','saveAttachmentFromResolver'].map(name=>[name,{prototype:{init:async(_request:Request)=>{nativeCalls++;return 202}}}]));
 const full={indexItems:async(_ids:unknown)=>{indexCalls++},queueItem:async(_item:unknown)=>{indexCalls++}};
 Object.assign(z,{Server:{Endpoints:Object.fromEntries(Object.entries(endpoints).map(([name,endpoint])=>['/connector/'+name,endpoint])),Connector:{SessionManager:{get:(id:string)=>sessionMap.get(id),create:(id:string)=>{const session={_items:{},getItemByConnectorKey(this:{_items:Record<string,unknown>},id:string){return this._items[id]},update:async()=>{throw Error('must not overwrite tags or collections')}};sessionMap.set(id,session);return session}}}},Fulltext:full,getTempDirectory:()=>({path:'/temp'})});
 Object.assign(z.File!,{putNetworkStream:async(path:string,stream:Uint8Array)=>{files.set(path,stream)}});
 Object.assign(z.Attachments!,{importFromFile:async(options:{file:string;parentItemID:number})=>{
  assert.equal(options.parentItemID,parent.id);assert.ok(files.has(options.file));imports++;
  const pdf=new FakeItem(100+imports,'PDF'+imports,1,'attachment',()=>z.libraries[0]!);pdf.attachmentContentType='application/pdf';pdf.hasLocalFile=true;pdf.parentItemID=parent.id;z.items.push(pdf);parent.attachmentIds.push(pdf.id);
  await full.queueItem(pdf);await full.indexItems([pdf.id]);return pdf;
 }});
 z.getMainWindow=()=>({IOUtils:{read:async(path:string,options:{maxBytes:number})=>{assert.equal(options.maxBytes,5);return files.get(path)!.slice(0,5)},write:async(path:string,bytes:Uint8Array)=>{files.set(path,bytes)},remove:async(path:string)=>{files.delete(path)},makeDirectory:async()=>{}},PathUtils:{join:(...parts:string[])=>parts.join('/')},Services:{prompt:{confirm:()=>{confirmCalls++;return accepted}}}} as unknown as RuntimeMainWindow);
 const bridge=createConnectorHandoff(z,prefs);assert.equal(bridge.bind(),true);
 const call=(name:keyof typeof endpoints,data:unknown,headers:Record<string,string>={})=>endpoints[name]!.prototype.init({data,headers});
 const arm=()=>bridge.prepare({libraryId:1,itemKey:'PARENT'},{number:22});
 const save=()=>call('saveItems',{sessionID:'session',items:[{id:'page-key',DOI:doi,title:'The target paper'}]});
 const upload=(data:Uint8Array=new TextEncoder().encode('%PDF-test'),standalone=false)=>call(standalone?'saveStandaloneAttachment':'saveAttachment',data,{'X-Metadata':JSON.stringify({sessionID:standalone?'standalone':'session',parentItemID:'page-key',url:'https://publisher.example/main.pdf',title:'main.pdf'}),'Content-Type':'application/pdf','Content-Length':String(data.length)});
 return{z,parent,bridge,files,prefs,call,arm,save,upload,sessionMap,accept:()=>{accepted=true},stats:()=>({nativeCalls,indexCalls,imports,confirmCalls})};
}
test('Connector精确DOI会话复用原条目，PDF上传刷新并持久记录，不索引正文或改标签收藏夹',async()=>{
 const f=setup(),events:unknown[]=[];f.bridge.subscribe(e=>events.push(e));await f.arm();assert.deepEqual(await f.save(),[201,'application/json']);
 await (f.sessionMap.get('session')!.update as ()=>Promise<void>)();assert.equal(await f.upload(),201);
 assert.deepEqual(f.stats(),{nativeCalls:0,indexCalls:0,imports:1,confirmCalls:0});assert.equal(f.z.items.filter(i=>i.itemType==='journalArticle').length,1);
 assert.deepEqual([...f.parent.tags],['keep-me']);assert.deepEqual([...f.parent.collectionIds],[7]);assert.equal(events.length,1);
 assert.equal(f.bridge.history().at(-1)!.action,'pdf_saved');assert.ok([...f.files.keys()].some(path=>path.endsWith('connector-handoff-log.json')));assert.ok(![...f.files.keys()].some(path=>path.endsWith('.pdf')));
 f.bridge.dispose();
});
test('重复、并发Connector上传至同一会话只保存一个附件',async()=>{
 const f=setup();await f.arm();await f.save();await Promise.all([f.upload(),f.upload()]);assert.equal(f.stats().imports,1);assert.equal(f.bridge.history().at(-1)!.action,'already_present');f.bridge.dispose();
});
test('未绑定保存和不同DOI继续原生流程，停用恢复所有端点',async()=>{
 const f=setup();await f.call('saveItems',{sessionID:'normal',items:[{id:'x',DOI:'10.1000/other'}]});await f.arm();await f.call('saveItems',{sessionID:'other',items:[{id:'x',DOI:'10.1000/other'}]});assert.equal(f.stats().nativeCalls,2);f.bridge.dispose();await f.save();assert.equal(f.stats().nativeCalls,3);
});
test('原DOI变更或HTML伪装PDF拒绝写入且不创建新文献',async()=>{
 const f=setup();await f.arm();await f.save();const html=await f.upload(new TextEncoder().encode('<html>'));assert.equal((html as unknown as [number])[0],409);assert.equal(f.stats().imports,0);
 f.parent.setField('DOI','10.1000/changed');const changed=await f.upload();assert.equal((changed as unknown as [number])[0],409);assert.equal(f.stats().imports,0);assert.equal(f.z.items.length,1);f.bridge.dispose();
});
test('直接PDF缺少DOI必须确认归属，取消不保存，确认后只保存附件不做识别',async()=>{
 const f=setup();await f.arm();const denied=await f.upload(undefined,true);assert.equal((denied as unknown as [number])[0],409);assert.equal(f.stats().imports,0);f.accept();const saved=await f.upload(undefined,true);assert.deepEqual(saved,[201,'application/json',JSON.stringify({canRecognize:false})]);assert.equal(f.stats().imports,1);assert.equal(f.stats().confirmCalls,2);assert.equal(f.stats().indexCalls,0);f.bridge.dispose();
});
test('绑定会话忽略网页快照及后台替代下载，附件父标识错误拒绝接收',async()=>{
 const f=setup();await f.arm();await f.save();assert.deepEqual(await f.call('saveSingleFile',{sessionID:'session'}),[200,'application/json']);assert.deepEqual(await f.call('hasAttachmentResolvers',{sessionID:'session'}),[200,'application/json','false']);
 const wrong=await f.call('saveAttachment',new Uint8Array(5),{'X-Metadata':JSON.stringify({sessionID:'session',parentItemID:'wrong'})});assert.equal((wrong as unknown as [number])[0],409);assert.equal(f.stats().nativeCalls,0);f.bridge.dispose();
});


test('禁用自动抓取的Optica仍可通过Connector手动保存到原条目',async()=>{
 const f=setup('10.1364/example');await f.arm();await f.save();assert.equal(await f.upload(),201);assert.equal(f.stats().imports,1);assert.equal(f.stats().indexCalls,0);assert.equal(f.z.items.filter(i=>i.itemType==='journalArticle').length,1);f.bridge.dispose();
});
