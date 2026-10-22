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

test('timeout is retried once and a successful second response is used',async()=>{
  const h=harness([]);let calls=0;
  h.Z.HTTP.request=async()=>{if(++calls===1)throw Error('Request timed out');return {response:{ok:true}}};
  assert.equal((await h.app.json('https://example.org',{cancelled:false})).ok,true);assert.equal(calls,2);
  h.Z.HTTP.request=async()=>{calls++;throw Error('Request timed out')};calls=0;
  await assert.rejects(h.app.json('https://example.org',{cancelled:false}),/timed out/);assert.equal(calls,2);
});
test('403 is not retried and cancellation during retry wait stops requests',async()=>{
  const h=harness([]);let calls=0;
  h.Z.HTTP.request=async()=>{calls++;throw Object.assign(Error('Forbidden'),{status:403})};
  await assert.rejects(h.app.json('https://example.org',{cancelled:false}),/Forbidden/);assert.equal(calls,1);
  const job={cancelled:false};calls=0;h.Z.HTTP.request=async()=>{calls++;throw Error('Request timed out')};
  h.Z.Promise.delay=async()=>{job.cancelled=true};
  await assert.rejects(h.app.json('https://example.org',job),/已停止/);assert.equal(calls,1);
});
test('empty publisher page is reported without dereferencing a null document',async()=>{
  const i=item(1),h=harness([i]);
  h.Z.HTTP.request=async(_m,url,o)=>({response:url.includes('crossref')?{message:{DOI:i.data.DOI}}:url.includes('europepmc')?{resultList:{result:[]}}:null});
  const row=(await preview(h,[i]))[0];
  assert.equal(await h.app.abstract(i,row,{cancelled:false}),null);
  assert.ok(row.errors.some(e=>e.includes('返回空页面')));assert.ok(row.errors.every(e=>!e.includes('querySelector')));assert.equal(i.saves,0);
});
test('manual paste requires preview and explicit confirmation, then records provenance',async()=>{
  const i=item(1),h=harness([i]),row=(await preview(h,[i]))[0];
  const ticket=await h.app.previewManual(row,longAbstract,'https://publisher.example/article');
  assert.equal(i.saves,0);assert.equal(h.writes.length,0);
  await assert.rejects(h.app.saveManual(ticket,false),/勾选确认/);
  await assert.rejects(h.app.saveManual({...ticket},true),/先预览/);
  const job=await h.app.saveManual(ticket,true);
  assert.equal(i.saves,1);assert.equal(i.data.abstractNote,longAbstract);assert.equal(job.rows[0].sources[0].method,'manual-paste');
  assert.equal(job.rows[0].sources[0].url,'https://publisher.example/article');
  await assert.rejects(h.app.saveManual(ticket,true),/先预览/);
});
test('manual paste rechecks existing abstract, target DOI, and library permissions at save time',async()=>{
  for(const change of ['abstract','doi','permission']){
    const i=item(1),h=harness([i]),row=(await preview(h,[i]))[0];
    const ticket=await h.app.previewManual(row,longAbstract,'https://publisher.example/article');
    if(change==='abstract')i.data.abstractNote='User text';
    if(change==='doi')i.data.DOI='10.1000/other';
    if(change==='permission')h.Z.Libraries.get=()=>({editable:false});
    await assert.rejects(h.app.saveManual(ticket,true));assert.equal(i.saves,0);assert.equal(h.app.busy,false);
  }
});
test('manual paste rejects invalid text/source and never saves without a journal',async()=>{
  const i=item(1),h=harness([i]),row=(await preview(h,[i]))[0];
  await assert.rejects(h.app.previewManual(row,'short','https://example.org'),/正文/);
  await assert.rejects(h.app.previewManual(row,longAbstract,'javascript:alert(1)'),/来源网页/);
  const ticket=await h.app.previewManual(row,longAbstract,'https://example.org');
  h.Z.File.putContentsAsync=async()=>{throw Error('disk full')};
  await assert.rejects(h.app.saveManual(ticket,true),/disk full/);assert.equal(i.saves,0);
});
test('open DOI uses the live item DOI and browser launcher',async()=>{
  const i=item(1),h=harness([i]),row=(await preview(h,[i]))[0];let launched;
  h.Z.launchURL=url=>{launched=url};
  assert.equal(await h.app.openDOI(row),'https://doi.org/10.1000/test1');assert.equal(launched,'https://doi.org/10.1000/test1');assert.equal(i.saves,0);
});

test('new providers require an exact DOI and use abstracts only',()=>{
  const expected='10.1000/test',wrong='10.1000/other';
  const words=longAbstract.split(' '),index={};words.forEach((w,i)=>(index[w]||=[]).push(i));
  assert.equal(C.openalex({doi:'https://doi.org/'+expected,abstract_inverted_index:index},expected),longAbstract);
  assert.equal(C.openalex({doi:wrong,abstract_inverted_index:index},expected),'');
  for(const invalid of [{a:[0],b:[2]},{a:[0],b:[0]},{a:[-1]},{a:[0.5]},{a:[10000]}])assert.equal(C.openalex({doi:expected,abstract_inverted_index:invalid},expected),'');
  assert.equal(C.semantic({externalIds:{DOI:expected},abstract:longAbstract},expected),longAbstract);
  assert.equal(C.semantic({externalIds:{DOI:wrong},abstract:longAbstract},expected),'');
  assert.equal(C.semantic({externalIds:{DOI:expected},tldr:{text:longAbstract}},expected),'');
  const data=doi=>({data:{attributes:{doi,descriptions:[{descriptionType:'Abstract',description:longAbstract},{descriptionType:'Methods',description:'Must not be used'}]}}});
  assert.equal(C.datacite(data(expected),expected),longAbstract);assert.equal(C.datacite(data(wrong),expected),'');
  assert.equal(C.pubmed({dois:[expected],abstractParts:[{label:'RESULTS',text:longAbstract}]},expected),'RESULTS: '+longAbstract);
  assert.equal(C.pubmed({dois:[wrong],abstractParts:[{text:longAbstract}]},expected),'');
});
test('OpenAlex fills an empty abstract after Crossref has none and records provider',async()=>{
  const i=item(1),h=harness([i]);const index={};longAbstract.split(' ').forEach((w,n)=>(index[w]||=[]).push(n));const calls=[];
  h.Z.HTTP.request=async(_m,url)=>{calls.push(url);return {response:url.includes('crossref')?{message:{DOI:i.data.DOI}}:{doi:i.data.DOI,abstract_inverted_index:index}}};
  const rows=await preview(h,[i]);await h.app.run(rows,{abstract:true,pdf:false});
  assert.equal(i.data.abstractNote,longAbstract);assert.equal(i.saves,1);assert.equal(calls.length,2);assert.equal(rows[0].sources[0].provider,'OpenAlex');
});
test('wrong OpenAlex DOI falls through and Semantic Scholar failure does not block DataCite',async()=>{
  const i=item(1),h=harness([i]);
  h.Z.HTTP.request=async(_m,url)=>{
    if(url.includes('crossref'))return{response:{message:{DOI:i.data.DOI}}};
    if(url.includes('openalex'))return{response:{doi:'10.1000/wrong',abstract_inverted_index:{Wrong:[0]}}};
    if(url.includes('europepmc'))return{response:{resultList:{result:[]}}};
    if(url.includes('semanticscholar'))throw Object.assign(Error('Rate limited'),{status:429});
    if(url.includes('datacite'))return{response:{data:{attributes:{doi:i.data.DOI,descriptions:[{descriptionType:'Abstract',description:longAbstract}]}}}};
    throw Error('Unexpected source');
  };
  const rows=await preview(h,[i]);await h.app.run(rows,{abstract:true,pdf:false});assert.equal(i.saves,1);assert.equal(rows[0].sources[0].provider,'DataCite');assert.ok(rows[0].errors.some(x=>x.includes('429')));
});
test('rate-limited provider is skipped for later items in the same job',async()=>{
  const a=item(1),b=item(2),h=harness([a,b]);let openalexCalls=0;
  h.Z.HTTP.request=async(_m,url)=>{
    const doi=url.includes('test2')?'10.1000/test2':'10.1000/test1';
    if(url.includes('crossref'))return{response:{message:{DOI:doi}}};
    if(url.includes('openalex')){openalexCalls++;throw Object.assign(Error('Rate limited'),{status:429})}
    return{response:{resultList:{result:[{doi,abstractText:longAbstract}]}}};
  };
  const rows=await preview(h,[a,b]);await h.app.run(rows,{abstract:true,pdf:false});assert.equal(openalexCalls,1);assert.equal(a.saves+b.saves,2);
  assert.ok(rows[1].attempts.some(x=>x.provider==='OpenAlex'&&x.status.includes('跳过')));
});
test('selection ignores notes, attachments, web pages, deleted, feed and addon items without promoting parents',async()=>{
  const paper=item(1),book=item(2);book.itemType='book';
  const note={...item(3),parentItemID:1,isRegularItem:()=>false};
  const pdf={...item(4),parentItemID:1,itemType:'attachment',isRegularItem:()=>false};
  const page={...item(5),itemType:'webpage'},deleted={...item(6),deleted:true},feed={...item(7),isFeedItem:true},addon=item(8,{title:' Addon Item '});
  const selected=[paper,book,note,pdf,page,deleted,feed,addon],h=harness(selected);
  const rows=await preview(h,selected);assert.deepEqual(Array.from(rows,x=>x.id),[1,2]);
  assert.equal((await preview(h,[note,pdf,page,addon])).length,0);
  const captured=await h.app.preview({ZoteroPane:{getSelectedItems:()=>[book]}},{scope:'selected'},[paper]);assert.equal(captured[0].id,1);
});
test('cancellation during metadata lookup prevents subsequent PDF requests',async()=>{
  const i=item(1),h=harness([i]);let pdfCalls=0;
  h.app.abstract=async()=>{h.app.jobs.at(-1).cancelled=true;return{text:longAbstract,source:'https://example.org'}};
  h.Z.Attachments.getFileResolvers=()=>{pdfCalls++;return []};
  const rows=await preview(h,[i]);await h.app.run(rows,{abstract:true,pdf:true});assert.equal(pdfCalls,0);assert.equal(i.saves,0);
});
