const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const C = require('../src/core.js');
const longAbstract = 'This original abstract describes an optical method, its experimental validation, and the main measured results.';

function item(id, fields={}) {
  const data={title:`Paper ${id}`,DOI:`10.1000/test${id}`,abstractNote:'',...fields};
  return {id,key:`KEY${id}`,itemType:'journalArticle',libraryID:1,deleted:false,saves:0,data,
    isRegularItem:()=>true,getField:k=>data[k]||'',getExtraField:()=>'',getAttachments:()=>[],
    setField(k,v){data[k]=v;},async saveTx(){this.saves++;}};
}
function harness(items) {
  const writes=[];let translatorOptions;
  const Z={Items:{get:id=>items.find(x=>x.id===id),getAsync:async id=>Array.isArray(id)?items.filter(x=>id.includes(x.id)):items.find(x=>x.id===id)},
    Libraries:{get:()=>({editable:true,filesEditable:true})},getMainWindows:()=>[],logError:()=>{},
    DataDirectory:{dir:'data'},
    File:{pathToFile:()=>({path:'data',append(x){this.path+='/'+x},clone(){return {...this}}}),createDirectoryIfMissingAsync:async()=>{},putContentsAsync:async(p,s)=>writes.push(JSON.parse(s))},
    Promise:{delay:async()=>{}},HTTP:{request:async()=>{throw Error('unexpected request')}},
    Attachments:{getFileResolvers:()=>[],addFileFromURLs:async()=>{throw Error('unexpected download')}},
    Translate:{Search:class{setIdentifier(){} async getTranslators(){return ['mock']} setTranslator(){} async translate(o){translatorOptions=o;return []}}},
    PDFWorker:{getFullText:async()=>({text:''})}};
  const context={Zotero:Z,PaperEnricherCore:C,console};vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),context);
  return {app:context.PaperEnricher,Z,writes,get translatorOptions(){return translatorOptions}};
}
async function preview(h,items) {return h.app.preview({ZoteroPane:{getSelectedItems:()=>items}},{scope:'selected'});}

test('DOI comparison rejects a different paper and normalizes DOI URLs',()=>{
  assert.equal(C.doi('https://doi.org/10.1364/OL.29.000872'),'10.1364/ol.29.000872');
  assert.throws(()=>C.crossref({DOI:'10.1000/wrong',abstract:longAbstract},'10.1000/right'),/不匹配/);
  assert.equal(C.europe({doi:'10.1000/wrong',abstractText:longAbstract},'10.1000/right'),'');
});
test('PDF extraction requires an explicit abstract and a closing boundary',()=>{
  assert.equal(C.extractAbstract('Header\nAbstract\n'+longAbstract+'\nKeywords: imaging'),longAbstract);
  assert.equal(C.extractAbstract('Header\n'+longAbstract+'\nIntroduction'), '');
  assert.equal(C.extractAbstract('Abstract\n'+longAbstract), '');
});
test('existing abstract is never overwritten',async()=>{
  const i=item(1,{abstractNote:'Existing text'}),h=harness([i]);const rows=await preview(h,[i]);
  await h.app.run(rows,{abstract:true,pdf:false});assert.equal(i.saves,0);assert.equal(i.data.abstractNote,'Existing text');
});
test('preview changes no items and collapses repeated selections',async()=>{
  const i=item(1),h=harness([i]);const rows=await preview(h,[i,i]);assert.equal(rows.length,1);assert.equal(i.saves,0);assert.equal(h.writes.length,0);
});
test('DOI-matched original abstract is saved once and provenance recorded',async()=>{
  const i=item(1),h=harness([i]);h.Z.HTTP.request=async()=>({response:{message:{DOI:i.data.DOI,abstract:'<p>'+longAbstract+'</p>'}}});
  const rows=await preview(h,[i]);await h.app.run(rows,{abstract:true,pdf:false});
  assert.equal(i.saves,1);assert.equal(i.data.abstractNote,longAbstract);assert.equal(rows[0].abstractStatus,'已补齐摘要');
  assert.ok(h.writes.at(-1).rows[0].sources[0].url.startsWith('https://api.crossref.org/works/'));
});
test('mismatched Crossref record is skipped in favor of exact Europe PMC match',async()=>{
  const i=item(1),h=harness([i]);h.Z.HTTP.request=async(method,url)=>({response:url.includes('crossref')?{message:{DOI:'10.1000/other',abstract:longAbstract}}:{resultList:{result:[{doi:i.data.DOI,abstractText:longAbstract}]}}});
  const rows=await preview(h,[i]);await h.app.run(rows,{abstract:true,pdf:false});assert.equal(i.saves,1);assert.match(rows[0].errors[0],/不匹配/);assert.match(rows[0].sources[0].url,/europepmc/);
});
test('existing local PDF is checked on disk and not downloaded again',async()=>{
  const i=item(1),pdf={id:3,attachmentContentType:'application/pdf',fileExists:async()=>true};i.getAttachments=()=>[3];
  const h=harness([i,pdf]);const rows=await preview(h,[i]);await h.app.run(rows,{abstract:false,pdf:true});assert.equal(rows[0].pdfMissing,false);assert.match(rows[0].pdfStatus,/跳过/);
});
test('read-only library does not save or download',async()=>{
  const i=item(1),h=harness([i]);h.Z.Libraries.get=()=>({editable:false,filesEditable:false});
  const rows=await preview(h,[i]);await h.app.run(rows,{abstract:true,pdf:true});assert.equal(i.saves,0);assert.match(rows[0].pdfStatus,/无附件写入权限/);assert.match(rows[0].abstractStatus,/无条目写入权限/);
});
test('cancel during lookup prevents saving and processing later items',async()=>{
  const a=item(1),b=item(2),h=harness([a,b]);h.Z.HTTP.request=async()=>{h.app.jobs.at(-1).cancelled=true;return {response:{message:{DOI:a.data.DOI,abstract:longAbstract}}}};
  const rows=await preview(h,[a,b]);await h.app.run(rows,{abstract:true,pdf:false});assert.equal(a.saves+b.saves,0);assert.equal(rows[1].abstractStatus,'待补齐');assert.equal(h.app.busy,false);
});
test('a failed item does not prevent a later successful item',async()=>{
  const a=item(1),b=item(2),h=harness([a,b]);h.app.abstract=async(i)=>{if(i.id===1)throw Error('source unavailable');return{text:longAbstract,source:'https://example.org/paper2'}};
  const rows=await preview(h,[a,b]);await h.app.run(rows,{abstract:true,pdf:false});assert.equal(a.saves,0);assert.equal(b.saves,1);assert.match(rows[0].errors[0],/source unavailable/);
});
test('cannot start mutations if initial journal write fails',async()=>{
  const i=item(1),h=harness([i]);h.Z.File.putContentsAsync=async()=>{throw Error('disk full')};
  const rows=await preview(h,[i]);const job=await h.app.run(rows,{abstract:true,pdf:true});assert.equal(i.saves,0);assert.match(job.status,/disk full/);assert.equal(h.app.busy,false);
});
test('PDF download uses built-in resolvers without custom endpoints',async()=>{
  const i=item(1),h=harness([i]);let methods,requested=false;
  h.Z.Attachments.getFileResolvers=(_i,m)=>{methods=m;return [{url:'https://publisher.example/paper.pdf'}]};
  h.Z.Attachments.addFileFromURLs=async(_i,r,o)=>{o.onBeforeRequest();requested=true;return{key:'PDFKEY',attachmentContentType:'application/pdf',getField:()=>r[0].url}};
  const rows=await preview(h,[i]);await h.app.run(rows,{abstract:false,pdf:true});assert.deepEqual([...methods],['doi','url','oa']);assert.equal(requested,true);assert.equal(rows[0].pdfStatus,'已下载 PDF');
});

test('bootstrap registers resources, loads the application, and cleans up on shutdown',async()=>{
  const h=harness([]),loaded=[];let destroyed=false;
  const context={Zotero:{...h.Z,initializationPromise:Promise.resolve()},console,
    Components:{classes:{'@mozilla.org/addons/addon-manager-startup;1':{getService:()=>({registerChrome:()=>({destruct(){destroyed=true}})})}},interfaces:{amIAddonManagerStartup:{}}},
    Services:{io:{newURI:s=>s},scriptloader:{loadSubScript:(uri,target)=>{loaded.push(uri);vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src',uri.split('/').at(-1)),'utf8'),target)}}}};
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/bootstrap.js'),'utf8'),context);
  await context.startup({resourceURI:{spec:'file:///test/'}});assert.equal(loaded.length,2);assert.equal(context.PaperEnricher.alive,true);
  context.shutdown();assert.equal(destroyed,true);
});
