import assert from 'node:assert/strict';import test from 'node:test';import {readFile} from 'node:fs/promises';
import {cstInstitutionScore} from '../../src/app/adapters/cst-policy.js';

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
test('机构固定匹配CSTCloud ID及国科大成员；新窗口登录链接留在原会话',async()=>{
 assert.ok(cstInstitutionScore('CSTCloud ID')>0);assert.ok(cstInstitutionScore('@-member@ucas.ac.cn')>0);assert.equal(cstInstitutionScore('University of Science and Technology of China'),0);assert.equal(cstInstitutionScore('University of Chinese Academy of Sciences'),0);
 const global=globalThis as typeof globalThis&{JSWindowActorChild?:unknown};const previous=global.JSWindowActorChild;global.JSWindowActorChild=class{};
 try{
  const raw=await readFile('src/app/actors/cst-access-child.mjs','utf8'),source=raw.replace("'../adapters/cst-policy.js'",JSON.stringify(new URL('../../src/app/adapters/cst-policy.js',import.meta.url).href));
  const {clickInCstSession}=await import('data:text/javascript,'+encodeURIComponent(source));
  let routed='';const win={location:{href:'https://link.springer.com/article/10.1007/example',assign:(u:string)=>{routed=u}}};
  clickInCstSession(win,{href:'https://wayf.springernature.com/?redirect=article',target:'_blank',click(){throw Error('Must not launch external browser')}});assert.equal(routed,'https://wayf.springernature.com/?redirect=article');
  const form={target:'_blank'};let clicked=false;clickInCstSession(win,{form,click(){clicked=true}});assert.equal(form.target,'_self');assert.equal(clicked,true);
 }finally{if(previous===undefined)delete global.JSWindowActorChild;else global.JSWindowActorChild=previous}
});
test('正式SAML表单识别j_username并保留proceed提交按钮及同窗口目标',async()=>{
 const global=globalThis as typeof globalThis&{JSWindowActorChild?:unknown};const previous=global.JSWindowActorChild;global.JSWindowActorChild=class{};
 try{
  const raw=await readFile('src/app/actors/cst-access-child.mjs','utf8'),source=raw.replace("'../adapters/cst-policy.js'",JSON.stringify(new URL('../../src/app/adapters/cst-policy.js',import.meta.url).href));const {PaperEnricherCstChild}=await import('data:text/javascript,'+encodeURIComponent(source));
  class Input {value='';dispatchEvent(){}}
  const account=new Input(),password=new Input();let clicked=false;const submit={name:'_eventId_proceed',click(){clicked=true}};
  const form={target:'_blank',action:'https://passport.escience.cn/idp/profile/SAML2/POST/SSO',querySelector:(selector:string)=>selector.includes('j_username')?account:selector.includes('_eventId_proceed')?submit:null,requestSubmit(){throw Error('Must preserve actual submit button click handlers')}};
  const field=Object.assign(password,{form}),win:{top?:unknown;HTMLInputElement:typeof Input;Event:unknown;setTimeout?:(fn:()=>void)=>unknown}={HTMLInputElement:Input,Event:class{},setTimeout:(fn:()=>void)=>{fn();return 1}};win.top=win;
  const actor=new PaperEnricherCstChild();actor.contentWindow=win;actor.document={location:{href:form.action},querySelectorAll:()=>[],querySelector:()=>field};
  assert.deepEqual(await actor.receiveMessage({name:'fillCst',data:{account:'dummy@example.invalid',password:'dummy'}}),{status:'submitted'});assert.equal(account.value,'dummy@example.invalid');assert.equal(password.value,'dummy');assert.equal(form.target,'_self');assert.equal(clicked,true);
 }finally{if(previous===undefined)delete global.JSWindowActorChild;else global.JSWindowActorChild=previous}
});
test('隐藏的退出模板不能当成认证成功，必须存在可见登录状态',async()=>{
 const global=globalThis as typeof globalThis&{JSWindowActorChild?:unknown};const previous=global.JSWindowActorChild;global.JSWindowActorChild=class{};
 try{
  const raw=await readFile('src/app/actors/cst-access-child.mjs','utf8'),source=raw.replace("'../adapters/cst-policy.js'",JSON.stringify(new URL('../../src/app/adapters/cst-policy.js',import.meta.url).href));const {PaperEnricherCstChild}=await import('data:text/javascript,'+encodeURIComponent(source));
  const logout={textContent:'退出',getClientRects:():unknown[]=>[]},actor=new PaperEnricherCstChild();actor.contentWindow={};actor.document={location:{href:'https://passport.escience.cn/'},title:'CST',head:{querySelector:()=>null},querySelector:()=>null,querySelectorAll:(s:string)=>s==='a,button'?[logout]:[]};
  assert.equal((await actor.receiveMessage({name:'inspect',data:{pdfSelectors:[]}})).authenticated,false);logout.getClientRects=()=>[{}];assert.equal((await actor.receiveMessage({name:'inspect',data:{pdfSelectors:[]}})).authenticated,true);
 }finally{if(previous===undefined)delete global.JSWindowActorChild;else global.JSWindowActorChild=previous}
});

test('PDF点击先回复再派发正常鼠标事件，不点击被验证页面或不同链接',async()=>{
 const global=globalThis as typeof globalThis&{JSWindowActorChild?:unknown};const previous=global.JSWindowActorChild;global.JSWindowActorChild=class{};
 try{
  const raw=await readFile('src/app/actors/cst-access-child.mjs','utf8'),source=raw.replace("'../adapters/cst-policy.js'",JSON.stringify(new URL('../../src/app/adapters/cst-policy.js',import.meta.url).href));const {PaperEnricherCstChild}=await import('data:text/javascript,'+encodeURIComponent(source));
  const events:string[]=[];let callback!:()=>void;
  const link={href:'https://link.springer.com/content/pdf/example.pdf',getClientRects:()=>[{}],scrollIntoView(){},getBoundingClientRect:()=>({left:10,top:20,width:100,height:20})};
  const actor=new PaperEnricherCstChild();actor.document={location:{href:'https://link.springer.com/article/example'},querySelectorAll:(s:string)=>s==='a[href]'?[link]:[]};actor.contentWindow={windowUtils:{sendMouseEvent:(type:string)=>events.push(type)},setTimeout:(fn:()=>void)=>{callback=fn;return 1}};
  const data={allowedHosts:['link.springer.com'],url:link.href};assert.equal((await actor.receiveMessage({name:'clickPdf',data})).status,'clicked');assert.equal(events.length,0);callback();assert.deepEqual(events,['mousedown','mouseup']);assert.equal((await actor.receiveMessage({name:'clickPdf',data:{...data,url:'https://other.test/example.pdf'}})).status,'blocked');
 }finally{if(previous===undefined)delete global.JSWindowActorChild;else global.JSWindowActorChild=previous}
});
