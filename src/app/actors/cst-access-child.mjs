import {trustedCstIdp,matchesHost,cstInstitutionScore} from '../adapters/cst-policy.js';

const challengeSelectors=['[class*="turnstile"]','iframe[src*="turnstile"]','#captcha','[id*="captcha" i]','[data-testid*="captcha" i]','[class*="captcha" i]','iframe[src*="recaptcha"]','iframe[src*="hcaptcha"]','iframe[src*="challenges.cloudflare.com"]','input[name*="captcha" i]','input[id*="captcha" i]','input[autocomplete="one-time-code"]','#challenge-running','#challenge-stage'];
const deniedText=/(not accessible|access denied|no access|purchase this article|sign in to access|无全文权限|无权访问|无法访问全文)/i;
const challengeText=/(are you a robot|confirm you are a human|reference number|verify you are human|checking your browser|just a moment|unusual traffic|access denied|人机验证|安全验证|请完成验证|正在验证)/i;
function challenge(doc){
 if(challengeSelectors.some(s=>[...doc.querySelectorAll(s)].some(e=>e.getClientRects().length)))return true;
 // 文本型验证页（如 ScienceDirect 的 Are you a robot?）：标题或正文命中即判定为挑战。
 try{
  const title=String(doc.title??'');
  const body=String(doc.body?.textContent??'').slice(0,4000);
  return challengeText.test(title)||challengeText.test(body);
 }catch{return false}
}
function setValue(win,input,value){const setter=Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value')?.set;if(setter)setter.call(input,value);else input.value=value;input.dispatchEvent(new win.Event('input',{bubbles:true}));input.dispatchEvent(new win.Event('change',{bubbles:true}));}
const institutionEntry=/institution(?:al)?\s+(?:log|sign)|(?:log|sign)\s*in\s+(?:via|through|with).*institution|access\s+through\s+your\s+(?:institution|organi[sz]ation)|机构登录|机构访问|shibboleth/i;
function destination(win,element){try{const raw=element.href;if(typeof raw!=='string'||!raw||raw.startsWith('javascript:'))return null;const u=new URL(raw,win.location.href),current=new URL(win.location.href);if(u.protocol!=='https:'||u.username||u.password)return null;if(u.origin===current.origin&&u.pathname===current.pathname&&u.search===current.search)return null;return u.href}catch{return null}}
function isIopArticlePdf(doc,link){
 if(doc.location.origin!=='https://iopscience.iop.org')return false;
 try{
  const url=new URL(link.href),meta=doc.head?.querySelector('meta[name="citation_pdf_url" i]')?.content;
  return url.origin===doc.location.origin&&!url.username&&!url.password&&url.pathname.endsWith('/pdf')&&!!meta&&new URL(meta,doc.location.href).href===url.href;
 }catch{return false}
}
/** Ordinary institutional links stay in the existing cookie context, including target=_blank links. */
export function clickInCstSession(win,element){const url=destination(win,element);if(url){win.location.assign(url);return}if(element.form)element.form.target='_self';if('target'in element)element.target='_self';element.click();}

export class PaperEnricherCstChild extends JSWindowActorChild {
 async receiveMessage(message){
  const doc=this.document,win=this.contentWindow,url=doc.location.href;
  if(this._routingDocument!==doc){
   this._routingDocument=doc;
   doc.addEventListener?.('click',event=>{
    const link=event.target?.closest?.('a[href]');if(!link)return;
    if(isIopArticlePdf(doc,link)){
     event.preventDefault();event.stopImmediatePropagation();
     win.location.assign(link.href);return;
    }
    const label=link.textContent?.trim()??'';
    if(label.length>160||(!cstInstitutionScore(label)&&!institutionEntry.test(label)))return;
    const target=destination(win,link);if(target){event.preventDefault();win.location.assign(target)}
   },true);
  }
  if(message.name==='inspect'){
   const meta=name=>doc.head?.querySelector(`meta[name="${name}" i]`)?.content??'';
   const candidates=[];const pdf=meta('citation_pdf_url');if(pdf)candidates.push(pdf);
   for(const selector of message.data?.pdfSelectors??[]){for(const a of doc.querySelectorAll(selector)){const link=a.href??a.src;if(link)candidates.push(link);if(candidates.length>=6)break;}}
   let doi=meta('citation_doi')||meta('dc.identifier');
   const password=!!doc.querySelector('input[type="password"]');
   const visible=(el)=>{try{if(!el.getClientRects?.().length)return false;const style=win.getComputedStyle?.(el);return style?.visibility!=='hidden'&&style?.display!=='none';}catch{return false}};const logoutVisible=[...doc.querySelectorAll('a,button')].some(el=>{if(!visible(el))return false;const label=(el.textContent??'').trim();return label.length>0&&label.length<=16&&/(退出|注销|账号|账户|系统|sign\s*out|log\s*out)/i.test(label);});const authenticated=trustedCstIdp(url)&&!password&&(logoutVisible||/\/(?:user|profile|dashboard|account|home)(?:\/|$)/i.test(new URL(url).pathname));
   const visibleIopPdf=doc.location.origin==='https://iopscience.iop.org'&&[...doc.querySelectorAll('a[href]')].some(a=>a.getClientRects().length&&isIopArticlePdf(doc,a));
   return{url,title:doc.title,doi,pdfUrls:[...new Set(candidates)].slice(0,6),visibleIopPdf,challenge:challenge(doc)||/just a moment|verify.*human|access denied|attention required|请稍候|人机验证|正在验证|安全验证/i.test(doc.title),passwordForm:password,trustedIdp:trustedCstIdp(url),authenticated,denied:deniedText.test(String(doc.title ?? ''))};
  }
  if(message.name==='clickPdf'){
   if(!matchesHost(new URL(url).hostname,message.data?.allowedHosts??[])||challenge(doc))return{status:'blocked'};
   const expected=message.data?.url;
   if(typeof expected!=='string')return{status:'not_found'};
   try{const u=new URL(expected);if(u.protocol!=='https:'||u.username||u.password||!matchesHost(u.hostname,message.data?.allowedHosts??[]))return{status:'blocked'}}catch{return{status:'blocked'}}
   const a=[...doc.querySelectorAll('a[href]')].find(a=>a.getClientRects().length&&a.href===expected);
   if(!a||!win.windowUtils?.sendMouseEvent)return{status:'not_found'};
   a.scrollIntoView({block:'center'});const r=a.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
   if(!r.width||!r.height||!Number.isFinite(x)||!Number.isFinite(y))return{status:'not_found'};
   const target=doc.elementFromPoint?.(x,y);if(target&&!a.contains(target))return{status:'blocked'};
   // Reply before navigation destroys this actor; dispatch a normal trusted link click.
   this._pdfClick=win.setTimeout(()=>{this._pdfClick=null;win.windowUtils.sendMouseEvent('mousedown',x,y,0,1,0);win.windowUtils.sendMouseEvent('mouseup',x,y,0,1,0)},100);
   return{status:'clicked'};
  }
  if(message.name==='cancelPdfClick'){if(this._pdfClick){win.clearTimeout(this._pdfClick);this._pdfClick=null}return null;}
  if(message.name==='fillCst'){
   if(!trustedCstIdp(url)||win.top!==win)return{status:'untrusted'};
   if(challenge(doc))return{status:'challenge'};
   const password=doc.querySelector('input[type="password"]'),form=password?.form;
   if(!form||!trustedCstIdp(new URL(form.action||url,url).href))return{status:'untrusted'};
   const account=form.querySelector('input[name="j_username" i],input[name="username" i],input[name="userName" i],input[name="loginName" i],input[name="email" i],input[autocomplete="username"],input[type="email"]');
   if(!account)return{status:'unknown_form'};
   setValue(win,account,message.data.account);setValue(win,password,message.data.password);
   const submit=form.querySelector('button[name="_eventId_proceed"],input[name="_eventId_proceed"]')??form.querySelector('button[type="submit"],input[type="submit"]')??[...doc.querySelectorAll('button,input[type="button"],a')].find(e=>e.getClientRects().length&&/^(?:登录|登\s*录|log\s*in|sign\s*in)$/i.test(String(e.value??e.textContent??'').trim()));
   form.target='_self';
   const later=typeof win.setTimeout==='function'?win.setTimeout.bind(win):setTimeout;if(submit){later(()=>{try{submit.click()}catch{}},60)}else if(form.requestSubmit){form.requestSubmit()}
   return{status:'submitted'};
  }
  if(message.name==='openCstLogin'){
   if(!trustedCstIdp(url)||challenge(doc))return{status:'untrusted'};
   for(const a of doc.querySelectorAll('a,button')){if(/^登[录陆]$|^log\s*in$|^sign\s*in$/i.test(a.textContent?.trim()??'')){if(a.href&&!trustedCstIdp(a.href))continue;clickInCstSession(win,a);return{status:'opened'}}}
   return{status:'not_found'};
  }
  if(message.name==='chooseCst'){
   if(!matchesHost(new URL(url).hostname,message.data?.allowedHosts??[]))return{status:'untrusted'};
   if(challenge(doc))return{status:'challenge'};
   for(const select of doc.querySelectorAll('select')){const option=[...select.options].filter(o=>cstInstitutionScore(o.text,o.value)>0).sort((a,b)=>cstInstitutionScore(b.text,b.value)-cstInstitutionScore(a.text,a.value))[0];if(option&&select.value!==option.value){select.value=option.value;select.dispatchEvent(new win.Event('change',{bubbles:true}));const submit=select.form?.querySelector('button[type="submit"],input[type="submit"]');if(submit)clickInCstSession(win,submit);return{status:'selected'};}}
   const selector=new URL(url).origin==='https://wayfinder.openathens.net'?'a,button,[role="button"],[role="option"],[role="menuitem"],li':'a,button,[role="option"]';
   const choices=[...doc.querySelectorAll(selector)].filter(e=>e.getClientRects().length&&(e.textContent?.trim().length??0)<160&&cstInstitutionScore(e.textContent?.trim()??'')>0).sort((a,b)=>cstInstitutionScore(b.textContent??'')-cstInstitutionScore(a.textContent??''));
   const choice=choices[0];
   if(choice){
    if(choice===this._selectedInstitution)return{status:'waiting'};
    if(choice.getAttribute('role')==='button'&&new URL(url).origin==='https://wayfinder.openathens.net'&&win.windowUtils?.sendMouseEvent){
     choice.scrollIntoView({block:'center'});
     const r=choice.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
     if(!choice.contains(doc.elementFromPoint(x,y)))return{status:'waiting'};
     this._selectedInstitution=choice;
     win.setTimeout(()=>{win.windowUtils.sendMouseEvent('mousedown',x,y,0,1,0);win.windowUtils.sendMouseEvent('mouseup',x,y,0,1,0)},100);
    }else{this._selectedInstitution=choice;clickInCstSession(win,choice)}
    return{status:'selected'};
   }
   const searchTerm=new URL(url).origin==='https://wayfinder.openathens.net'?'CST':'CSTCloud';
   for(const input of doc.querySelectorAll('input[type="search"],input[type="text"]')){if(/institut|organi[sz]ation|机构|学校/i.test([input.placeholder,input.name,input.getAttribute('aria-label')].join(' '))){if(input.value===searchTerm)return{status:'waiting'};setValue(win,input,searchTerm);return{status:'searching'};}}
   for(const a of doc.querySelectorAll('a,button,[role="button"]')){const text=a.getAttribute('aria-label')||a.textContent?.trim()||'';if(a.getClientRects().length&&text.length<130&&institutionEntry.test(text)){clickInCstSession(win,a);return{status:'opened'};}}
   return{status:'not_found'};
  }
  return null;
 }
}
