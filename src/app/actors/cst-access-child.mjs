import {trustedCstIdp,matchesHost} from '../adapters/cst-policy.js';

const challengeSelectors=['iframe[src*="recaptcha"]','iframe[src*="hcaptcha"]','iframe[src*="challenges.cloudflare.com"]','input[name*="captcha" i]','input[id*="captcha" i]','input[autocomplete="one-time-code"]','#challenge-running','#challenge-stage'];
function challenge(doc){return challengeSelectors.some(s=>[...doc.querySelectorAll(s)].some(e=>e.getClientRects().length));}
function setValue(win,input,value){const setter=Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value')?.set;if(setter)setter.call(input,value);else input.value=value;input.dispatchEvent(new win.Event('input',{bubbles:true}));input.dispatchEvent(new win.Event('change',{bubbles:true}));}

export class PaperEnricherCstChild extends JSWindowActorChild {
 async receiveMessage(message){
  const doc=this.document,win=this.contentWindow,url=doc.location.href;
  if(message.name==='inspect'){
   const meta=name=>doc.head?.querySelector(`meta[name="${name}" i]`)?.content??'';
   const candidates=[];const pdf=meta('citation_pdf_url');if(pdf)candidates.push(pdf);
   for(const selector of message.data?.pdfSelectors??[]){for(const a of doc.querySelectorAll(selector)){const link=a.href??a.src;if(link)candidates.push(link);if(candidates.length>=6)break;}}
   let doi=meta('citation_doi')||meta('dc.identifier');
   const password=!!doc.querySelector('input[type="password"]');
   return{url,title:doc.title,doi,pdfUrls:[...new Set(candidates)].slice(0,6),challenge:challenge(doc)||/just a moment|verify.*human|access denied|attention required|请稍候|人机验证|正在验证|安全验证/i.test(doc.title),passwordForm:password,trustedIdp:trustedCstIdp(url)};
  }
  if(message.name==='fillCst'){
   if(!trustedCstIdp(url)||win.top!==win)return{status:'untrusted'};
   if(challenge(doc))return{status:'challenge'};
   const password=doc.querySelector('input[type="password"]'),form=password?.form;
   if(!form||!trustedCstIdp(new URL(form.action||url,url).href))return{status:'untrusted'};
   const account=form.querySelector('input[name="username" i],input[name="userName" i],input[name="loginName" i],input[name="email" i],input[type="email"]');
   if(!account)return{status:'unknown_form'};
   setValue(win,account,message.data.account);setValue(win,password,message.data.password);
   if(form.requestSubmit)form.requestSubmit();else form.querySelector('button[type="submit"],input[type="submit"]')?.click();
   return{status:'submitted'};
  }
  if(message.name==='chooseCst'){
   if(!matchesHost(new URL(url).hostname,message.data?.allowedHosts??[]))return{status:'untrusted'};
   if(challenge(doc))return{status:'challenge'};
   const pattern=/CST\s*Cloud|China Science and Technology Network|China\/CAS Access Federation/i;
   for(const select of doc.querySelectorAll('select')){const option=[...select.options].find(o=>pattern.test(o.text));if(option){select.value=option.value;select.dispatchEvent(new win.Event('change',{bubbles:true}));const submit=select.form?.querySelector('button[type="submit"],input[type="submit"]');submit?.click();return{status:'selected'};}}
   for(const element of doc.querySelectorAll('a,button,[role="option"]')){const text=element.textContent?.trim()??'';if(text.length<160&&pattern.test(text)){element.click();return{status:'selected'};}}
   for(const input of doc.querySelectorAll('input[type="search"],input[type="text"]')){if(/institut|organi[sz]ation/i.test([input.placeholder,input.name,input.getAttribute('aria-label')].join(' '))){setValue(win,input,'CSTCloud');return{status:'searching'};}}
   for(const a of doc.querySelectorAll('a,button')){const text=a.textContent?.trim()??'';if(text.length<130&&/institution(?:al)?\s+(?:log|sign)|(?:log|sign)\s*in\s+(?:via|through|with).*institution|access\s+through\s+your\s+(?:institution|organi[sz]ation)|机构登录|机构访问|shibboleth/i.test(text)){a.click();return{status:'opened'};}}
   return{status:'not_found'};
  }
  return null;
 }
}
