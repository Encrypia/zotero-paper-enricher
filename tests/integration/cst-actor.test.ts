import assert from 'node:assert/strict';import test from 'node:test';import {readFile} from 'node:fs/promises';

test('页面 actor 识别人机验证，不在第三方页面填写机构密码，也不读取正文',async()=>{
 const global=globalThis as typeof globalThis&{JSWindowActorChild?:unknown};const previous=global.JSWindowActorChild;
 global.JSWindowActorChild=class {};
 try{
  const raw=await readFile('src/app/actors/cst-access-child.mjs','utf8');
  const source=raw.replace("'../adapters/cst-policy.js'",JSON.stringify(new URL('../../src/app/adapters/cst-policy.js',import.meta.url).href));
  const {PaperEnricherCstChild}=await import('data:text/javascript,'+encodeURIComponent(source));
  const actor=new PaperEnricherCstChild();
  const doc={location:{href:'https://www.sciencedirect.com/science/article/example'},title:'请稍候…',head:{querySelector:()=>null},querySelector:()=>null,querySelectorAll:()=>[],get body():never{throw Error('must not read body')}};
  actor.document=doc;actor.contentWindow={};
  const page=await actor.receiveMessage({name:'inspect',data:{pdfSelectors:[]}});assert.equal(page.challenge,true);assert.equal(page.doi,'');
  assert.deepEqual(await actor.receiveMessage({name:'fillCst',data:{account:'dummy',password:'dummy'}}),{status:'untrusted'});
  assert.deepEqual(await actor.receiveMessage({name:'chooseCst',data:{allowedHosts:['pubs.acs.org']}}),{status:'untrusted'});
  doc.location.href='https://passport.escience.cn/login';
  doc.querySelectorAll=()=>[{getClientRects:()=>[{}]}] as never;
  actor.contentWindow={};actor.contentWindow.top=actor.contentWindow;
  assert.deepEqual(await actor.receiveMessage({name:'fillCst',data:{account:'dummy',password:'dummy'}}),{status:'challenge'});
 }finally{if(previous===undefined)delete global.JSWindowActorChild;else global.JSWindowActorChild=previous}
});
