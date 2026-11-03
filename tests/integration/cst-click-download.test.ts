import assert from 'node:assert/strict';import test from 'node:test';
import {captureCstClickDownload,type CstClickCapture,type CstNativeDownload} from '../../src/app/adapters/cst-click-download.js';
function fixture(){
 let delegated=0,destination:unknown,removed=0,stopped=0,canceled=0;
 const old=()=>{delegated++},picker={promptForSaveToFileAsync:old as CstClickCapture['picker']['promptForSaveToFileAsync']};
 const download:CstNativeDownload={target:{path:'owned.pdf'},succeeded:true,currentBytes:5,totalBytes:5,async cancel(){canceled++}};
 const io:CstClickCapture={picker,targetFile:{owned:true},targetPath:'owned.pdf',matchesSource:url=>url==='https://publisher.test/paper.pdf',list:{async getAll(){return[download]}},async click(){picker.promptForSaveToFileAsync({source:{spec:'https://publisher.test/unrelated.pdf'},saveDestinationAvailable(){throw Error('Do not capture another download')}});picker.promptForSaveToFileAsync({source:{spec:'https://publisher.test/paper.pdf'},saveDestinationAvailable(file){destination=file}});return true},stopNavigation(){stopped++},async read(){return new Uint8Array([37,80,68,70,45])},async remove(){removed++}};
 return{io,old,download,report:()=>({delegated,destination,removed,stopped,canceled})};
}
test('页面点击下载自动指定目标，仅接管对应论文，校验PDF后清理临时文件并恢复保存器',async()=>{
 const f=fixture(),bytes=await captureCstClickDownload(f.io,new AbortController().signal);assert.equal(bytes?.length,5);assert.equal(f.io.picker.promptForSaveToFileAsync,f.old);assert.deepEqual(f.report(),{delegated:1,destination:f.io.targetFile,removed:1,stopped:0,canceled:0});
});
test('停止实际取消当前下载、恢复保存器；晚到结果不会写入',async()=>{
 const f=fixture(),controller=new AbortController();f.download.succeeded=false;f.io.list.getAll=async()=>{controller.abort();return[f.download]};
 await assert.rejects(captureCstClickDownload(f.io,controller.signal),/已停止/);assert.equal(f.io.picker.promptForSaveToFileAsync,f.old);assert.equal(f.report().canceled,1);assert.equal(f.report().stopped,1);assert.equal(f.report().removed,1);
});
test('下载得到HTML或失败时不作为PDF，失败与并发拒绝都恢复原保存器',async()=>{
 const f=fixture();f.io.read=async()=>new Uint8Array([60,104,116,109,108]);assert.equal(await captureCstClickDownload(f.io,new AbortController().signal),null);assert.equal(f.io.picker.promptForSaveToFileAsync,f.old);
 let finish!:(ok:boolean)=>void;f.io.click=()=>new Promise(r=>{finish=r});const running=captureCstClickDownload(f.io,new AbortController().signal);await assert.rejects(captureCstClickDownload(f.io,new AbortController().signal),/正在运行/);finish(false);await running;assert.equal(f.io.picker.promptForSaveToFileAsync,f.old);
});
