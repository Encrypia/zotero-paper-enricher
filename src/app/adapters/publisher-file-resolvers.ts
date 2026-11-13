import type {RuntimeZotero} from '../runtime.js';
import {normalizeDoi} from '../../modules/storage/index.js';

function check(signal:AbortSignal):void {if(signal.aborted)throw Error('已停止')}

/** Only derive a PDF from a canonical MDPI article URL reached through this DOI. */
export function mdpiPdfUrl(value:string):string|null {
 try {
  const url=new URL(value);
  if(url.protocol!=='https:'||url.hostname!=='www.mdpi.com'||url.username||url.password)return null;
  if(!/^\/\d{4}-\d{3}[\dX]\/\d+\/\d+\/\d+\/?$/i.test(url.pathname))return null;
  return `${url.origin}${url.pathname.replace(/\/$/,'')}/pdf`;
 }catch{return null}
}

export function mdpiFileResolver(z:RuntimeZotero,rawDoi:string,signal:AbortSignal):(()=>Promise<unknown[]>)|null {
 const doi=normalizeDoi(rawDoi);
 if(!doi?.startsWith('10.3390/'))return null;
 return async()=>{
  check(signal);
  if(!z.HTTP)return [];
  const response=await z.HTTP.request('GET',`https://doi.org/${doi}`,{
   responseType:'text',followRedirects:true,timeout:20000,errorDelayMax:0,noRetryOnThrottle:true,
   successCodes:[200],
  });
  check(signal);
  if(response.status!==200)return [];
  const url=mdpiPdfUrl(response.responseURL??'');
  return url?[{url,accessMethod:'publisher-mdpi'}]:[];
 };
}

function pause(ms:number,signal:AbortSignal):Promise<void>{
 check(signal);
 return new Promise((resolve,reject)=>{
  const cancel=()=>{clearTimeout(timer);reject(Error('已停止'))};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve()},ms);
  signal.addEventListener('abort',cancel,{once:true});
 });
}

/** Native onRequestError is synchronous; defer the cancellable backoff to onBeforeRequest. */
export function frontiersRetryHooks(signal:AbortSignal,wait=pause){
 let frontiers=false,retried=false,backoff=false;
 return {
  async onBeforeRequest(url:string){
   check(signal);
   try{const host=new URL(url).hostname;frontiers=host==='frontiersin.org'||host.endsWith('.frontiersin.org')}catch{frontiers=false}
   if(backoff){backoff=false;await wait(1000,signal);check(signal)}
  },
  onRequestError(error:unknown):boolean{
   if(signal.aborted||!frontiers||retried||!error||typeof error!=='object')return false;
   const e=error as {status?:number;xmlhttp?:{status?:number};name?:string;message?:string};
   const status=e.status??e.xmlhttp?.status;
   // Zotero.HTTP.TimeoutException inherits Error.name instead of setting its own name.
   const timeout=status===undefined&&(e.name==='TimeoutException'||/^Request timed out(?: after \d+ ms)?$/.test(e.message??''));
   if(!(status===0||(status!==undefined&&status>=500&&status<=599)||timeout))return false;
   retried=true;backoff=true;return true;
  },
 };
}
