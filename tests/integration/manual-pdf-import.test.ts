import assert from 'node:assert/strict';
import test from 'node:test';
import {pickLocalPdf} from '../../src/app/adapters/cst-native.js';
import {createFakeZotero} from './helpers/fake-runtime.js';
import type {RuntimeMainWindow} from '../../src/app/runtime.js';
function setup(header='%PDF-',cancel=false){
 const z=createFakeZotero({items:[{key:'PARENT',fields:{DOI:'10.1080/example'}}]});
 const parent=z.items[0]!;let imports=0,reads=0;
 const native=z as unknown as {Fulltext:unknown};
 native.Fulltext={indexItems:async()=>{throw Error('禁止索引正文')},queueItem:async()=>{throw Error('禁止索引正文')}};
 const picker={init:()=>{},appendFilter:()=>{},file:{path:'C:/downloads/paper.pdf'},open:(done:(result:number)=>void)=>done(cancel?1:0)};
 z.getMainWindow=()=>({browsingContext:{},Ci:{nsIFilePicker:{modeOpen:0,returnOK:0}},Cc:{'@mozilla.org/filepicker;1':{createInstance:()=>picker}},IOUtils:{read:async(_path:string,options:{maxBytes:number})=>{assert.equal(options.maxBytes,5);reads++;return new TextEncoder().encode(header)}}} as unknown as RuntimeMainWindow);
 (z.Attachments as unknown as {importFromFile:unknown}).importFromFile=async(options:{parentItemID:number})=>{assert.equal(options.parentItemID,parent.id);imports++;return parent};
 return{z,parent,stats:()=>({imports,reads})};
}
test('手动PDF只读五字节文件头并保存到原条目',async()=>{
 const f=setup();assert.equal(await pickLocalPdf(f.z,f.parent,new AbortController().signal),true);assert.deepEqual(f.stats(),{imports:1,reads:1});
});
test('取消或选中HTML不产生附件',async()=>{
 const cancelled=setup('%PDF-',true);assert.equal(await pickLocalPdf(cancelled.z,cancelled.parent,new AbortController().signal),false);assert.deepEqual(cancelled.stats(),{imports:0,reads:0});
 const html=setup('<html');await assert.rejects(pickLocalPdf(html.z,html.parent,new AbortController().signal),/不是有效 PDF/);assert.equal(html.stats().imports,0);
});
test('手动选择时已停止则不读取或保存文件',async()=>{
 const f=setup(),abort=new AbortController();abort.abort();await assert.rejects(pickLocalPdf(f.z,f.parent,abort.signal),/已停止/);assert.deepEqual(f.stats(),{imports:0,reads:0});
});
