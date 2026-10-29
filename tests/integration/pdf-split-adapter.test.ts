import test from 'node:test';import assert from 'node:assert/strict';
import {createZoteroLibraryGateway} from '../../src/app/adapters/zotero-library.js';
import {readPdfBibliography} from '../../src/app/adapters/pdf-bibliography.js';
import {createMockJobContext} from '../../src/contracts/mocks/index.js';
import type {RuntimeZotero} from '../../src/app/runtime.js';
function fixture(){
 const saved:Array<{fields:Record<string,string>;collections:number[];creators:unknown[]}>=[];
 const parent={id:2,libraryID:1,key:'PARENT',getField:()=> 'Original article title',getCollections:()=>[11,12]};
 const pdf={id:3,key:'PDF',parentID:2,libraryID:1,attachmentContentType:'application/pdf',save:async()=>3};
 let selected=21,calls=0;
 class Item{libraryID=1;id=4;key='NEWPDF';fields:Record<string,string>={};collections:number[]=[];creators:unknown[]=[];
 setField(name:string,value:string){this.fields[name]=value}setCreators(value:unknown[]){this.creators=value}addToCollection(id:number){this.collections.push(id)}async save(){saved.push(this);return this.id}}
 class Search{setIdentifier(value:unknown){assert.deepEqual(value,{DOI:'10.1000/pdf'})}async getTranslators(){return [{}]}setTranslator(){}async translate(options:unknown){calls++;assert.deepEqual(options,{libraryID:false,saveAttachments:false});return [{itemType:'journalArticle',title:'Actual PDF article title',DOI:'10.1000/pdf',publicationTitle:'PDF Journal',date:'2025',volume:'8',abstractNote:'PDF abstract',creators:[{lastName:'Author',firstName:'A'}],attachments:[{url:'ignore'}],tags:['ignore']}];}}
 const zotero={Items:{getByLibraryAndKeyAsync:async(_lib:number,key:string)=>key==='PDF'?pdf:parent},Collections:{get:()=>false},Item,DB:{executeTransaction:async(fn:()=>Promise<unknown>)=>fn()},Translate:{Search},getMainWindow:()=>({ZoteroPane:{getSelectedCollection:()=>({id:selected,libraryID:1})}})}as unknown as RuntimeZotero;
 return{zotero,pdf,parent,saved,setSelected:(id:number)=>{selected=id},calls:()=>calls};
}
test('PDF独立条目解析自己的元数据、进入当前收藏夹，保留原条目且只创建一篇',async()=>{
 const f=fixture();const result=await createZoteroLibraryGateway(f.zotero).splitPdfAttachment!({libraryId:1,itemKey:'PARENT'},{libraryId:1,itemKey:'PDF'},'Actual PDF article title','10.1000/pdf',createMockJobContext());
 assert.equal(result.itemKey,'NEWPDF');assert.equal(f.pdf.parentID,4);assert.equal(f.saved.length,1);assert.equal(f.calls(),1);
 assert.deepEqual(f.saved[0]!.collections,[21]);assert.equal(f.saved[0]!.fields.publicationTitle,'PDF Journal');assert.equal(f.saved[0]!.fields.title,'Actual PDF article title');assert.equal(f.saved[0]!.fields.date,'2025');assert.equal(f.saved[0]!.creators.length,1);assert.equal(f.parent.getField(),'Original article title');assert.equal(f.saved[0]!.fields.attachments,undefined);
});
test('元数据 DOI 冲突不混入错误结果，保留 PDF 题名与 DOI',async()=>{
 const f=fixture();const runtime=f.zotero as unknown as {Translate:{Search:new()=>unknown}};
 runtime.Translate.Search=class{setIdentifier(){}async getTranslators(){return [{}]}setTranslator(){}async translate(){return[{title:'Wrong metadata title',DOI:'10.1000/other',publicationTitle:'Wrong Journal'}]}};
 const result=await readPdfBibliography(f.zotero,'Actual PDF article title','10.1000/pdf');assert.deepEqual(result.fields,{title:'Actual PDF article title',DOI:'10.1000/pdf'});assert.equal(f.saved.length,0);
});
test('检索期间停止不创建条目、不移动PDF，晚到元数据也不写',async()=>{
 const f=fixture(),ctx=createMockJobContext();let resolve!:(data:unknown[])=>void;
 const runtime=f.zotero as unknown as {Translate:{Search:new()=>unknown}};
 runtime.Translate.Search=class{setIdentifier(){}async getTranslators(){return [{}]}setTranslator(){}translate(){return new Promise<unknown[]>(done=>{resolve=done})}};
 const pending=createZoteroLibraryGateway(f.zotero).splitPdfAttachment!({libraryId:1,itemKey:'PARENT'},{libraryId:1,itemKey:'PDF'},'Actual PDF article title','10.1000/pdf',ctx);
 for(let i=0;i<20&&!resolve;i++)await new Promise(done=>setTimeout(done,0));ctx.cancel();await assert.rejects(pending,/取消/);resolve([]);await new Promise(done=>setTimeout(done,0));assert.equal(f.saved.length,0);assert.equal(f.pdf.parentID,2);
});
