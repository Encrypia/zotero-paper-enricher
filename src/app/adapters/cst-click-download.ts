/** Capture only the active paper's native save prompt; other downloads keep their normal picker. */
export interface CstNativeDownload {
 target:{path:string};succeeded:boolean;error?:unknown;currentBytes:number;totalBytes:number;
 cancel():Promise<unknown>;
}
interface Launcher {source:{spec:string};saveDestinationAvailable(file:unknown):void;cancel?(reason:number):void}
type SavePrompt=(launcher:Launcher,...args:unknown[])=>unknown;
export interface CstClickCapture {
 picker:{promptForSaveToFileAsync:SavePrompt};targetFile:unknown;targetPath:string;
 matchesSource(url:string):boolean;
 list:{getAll():Promise<CstNativeDownload[]>};click():Promise<boolean>;stopNavigation():void;
 waitForSavePromptMs?:number;
 onSavePrompt?(elapsedMs:number):void;
 needsHumanVerification?():Promise<boolean>;
 read(path:string):Promise<Uint8Array>;remove(path:string):Promise<unknown>;
}
let capturing=false;
const delay=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
 const cancel=()=>{clearTimeout(timer);reject(Error('已停止'))};const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve()},200);
 signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
});
export async function captureCstClickDownload(io:CstClickCapture,signal:AbortSignal):Promise<Uint8Array|null>{
 if(signal.aborted)throw Error('已停止');if(capturing)throw Error('已有页面下载正在运行');capturing=true;
 const old=io.picker.promptForSaveToFileAsync;let download:CstNativeDownload|undefined,finished=false,matchedAt:number|undefined;
 const startedAt=Date.now();
 const wrapped:SavePrompt=function(this:unknown,launcher,...args){
  if(!io.matchesSource(launcher.source?.spec??''))return old.call(this,launcher,...args);
  if(signal.aborted){launcher.cancel?.(0x804b0002);return undefined}
  if(matchedAt===undefined){matchedAt=Date.now();io.onSavePrompt?.(matchedAt-startedAt)}
  return launcher.saveDestinationAvailable(io.targetFile);
 };
 io.picker.promptForSaveToFileAsync=wrapped;
 try{
  if(!await io.click())return null;
  const start=Date.now();let lastProgress=start,lastBytes=0,lastVerificationCheck=start;
  while(!signal.aborted&&Date.now()-start<180000){
   download=(await io.list.getAll()).find(d=>d.target.path===io.targetPath);
   if(download){
    if(download.currentBytes>100*1024*1024||download.totalBytes>100*1024*1024)throw Error('PDF 超过 100MB，需手动处理');
    if(download.error)return null;
    if(download.currentBytes>lastBytes){lastBytes=download.currentBytes;lastProgress=Date.now()}
    if(download.succeeded){const bytes=await io.read(io.targetPath);if(signal.aborted)throw Error('已停止');if(bytes.length>100*1024*1024)throw Error('PDF 超过 100MB，需手动处理');finished=true;return bytes.length>=5&&[37,80,68,70,45].every((v,i)=>bytes[i]===v)?bytes:null}
   }
   const now=Date.now();
   if(matchedAt===undefined&&io.needsHumanVerification&&now-lastVerificationCheck>=1000){
    lastVerificationCheck=now;
    if(await io.needsHumanVerification())return null;
   }
   if(matchedAt===undefined){if(now-start>(io.waitForSavePromptMs??20000))return null}
   else if(now-Math.max(lastProgress,matchedAt)>45000)return null;
   await delay(signal);
  }
  if(signal.aborted)throw Error('已停止');return null;
 }finally{
  if(io.picker.promptForSaveToFileAsync===wrapped)io.picker.promptForSaveToFileAsync=old;
  try{if(!finished){io.stopNavigation();if(download&&!download.succeeded)await download.cancel()}}
  finally{try{await io.remove(io.targetPath)}finally{capturing=false}}
 }
}
