import type {RuntimeZotero} from '../runtime.js';
import {joinLocalPath} from './local-path.js';

interface Proxy {type:string;host:string;port:number;failoverProxy?:Proxy|null}
interface Host {
 Components?:{classes:Host['Cc'];interfaces:Host['Ci']};
 Services?:{io:{newURI(url:string):unknown};prefs:{getIntPref(key:string):number}};
 ChromeUtils:{importESModule(path:string):{Services:{io:{newURI(url:string):unknown};prefs:{getIntPref(key:string):number}}}};
 Cc:Record<string,{getService(iid:unknown):{asyncResolve(uri:unknown,flags:number,callback:{onProxyAvailable(request:unknown,uri:unknown,proxy:Proxy|null,status:number):void}):unknown}}>;
 Ci:{nsIProtocolProxyService:unknown};
}
export async function resolveGoProxy(z:RuntimeZotero,nativeServices?:unknown):Promise<unknown>{
 const host=z.getMainWindow?.() as unknown as Host;
 const Services=(nativeServices as Host['Services'])??host.Services??host.ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs').Services;
 const classes=host.Components?.classes??host.Cc,interfaces=host.Components?.interfaces??host.Ci;
 const service=classes['@mozilla.org/network/protocol-proxy-service;1']!.getService(interfaces.nsIProtocolProxyService);
 return new Promise(resolve=>{
  const timer=setTimeout(()=>resolve({error:'proxy-resolution-timeout'}),5000);
  service.asyncResolve(Services.io.newURI('https://opencode.ai/inference/go/v1/models'),0,{
   onProxyAvailable(_request,_uri,proxy,status){
    clearTimeout(timer);const chain:unknown[]=[];
    for(let p=proxy;p&&chain.length<5;p=p.failoverProxy??null)chain.push({type:p.type,host:p.host,port:p.port});
    resolve({mode:Services.prefs.getIntPref('network.proxy.type'),status,chain:chain.length?chain:[{type:'direct'}]});
   },
  });
 });
}

/** Explicit local one-shot request only; no arbitrary URL/code and no inference call. */
export async function runRequestedGoDiagnostic(z:RuntimeZotero,list:()=>Promise<{ok:boolean;models:string[];note:string|null}>,nativeServices?:unknown):Promise<void>{
 if(!z.DataDirectory?.dir||!z.File?.getContentsAsync||!z.File.putContentsAsync)return;
 const directory=joinLocalPath(z.DataDirectory.dir,'paper-enricher');
 const request=joinLocalPath(directory,'go-network-diagnostic.request');
 try{if((await z.File.getContentsAsync(request)).trim()!=='go-models-v1')return}catch{return}
 await z.File.putContentsAsync(request,'consumed');
 let proxy:unknown;try{proxy=await resolveGoProxy(z,nativeServices)}catch(e){proxy={error:'proxy-resolution-unavailable',detail:e instanceof Error?e.message:'native API unavailable'}}
 let result;const start=Date.now();
 try{const r=await list();result={ok:r.ok,modelCount:r.models.length,note:r.note}}catch{result={ok:false,note:'native-model-request-failed'}}
 await z.File.putContentsAsync(joinLocalPath(directory,'go-network-diagnostic.json'),JSON.stringify({at:new Date().toISOString(),proxy,result,elapsedMs:Date.now()-start},null,2));
}
