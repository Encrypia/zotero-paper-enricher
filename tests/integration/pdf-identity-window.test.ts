import test from 'node:test';import assert from 'node:assert/strict';
import {mountPdfIdentityWindow,type PdfIdentityWindow} from '../../src/app/windows/pdf-identity.js';
import {FakeDocument} from '../ui/helpers/fake-dom.js';
import type {PdfIdentityChoice} from '../../src/app/adapters/pdf-identity-dialog.js';

const issueTemplate={attachment:{libraryId:1,itemKey:'PDF'},itemTitle:'Original title',itemDoi:null,pdfDoi:null,checkedAt:'2026-10-29'};

function harness(pdfTitle:string,confirmAnswer=true){
 const doc=new FakeDocument();
 for(const id of ['item-title','pdf-title','open-pdf','split','match','broken','defer','unknown','status'])doc.addElement(id,'input');
 const choices:Array<{choice:PdfIdentityChoice;title?:string}>=[];
 const asked:string[]=[];
 let closes=0;
 const listeners=new Map<string,(event:{key?:string})=>void>();
 const win={
  document:{getElementById:(id:string)=>doc.getElementById(id),body:{scrollHeight:600}} as unknown as PdfIdentityWindow['document'],
  close(){closes++;},
  resizeTo(){},
  outerHeight:0,innerHeight:0,
  screen:{availWidth:1200,availHeight:900},
  addEventListener(type:string,fn:(event:{key?:string})=>void){listeners.set(type,fn);},
  confirm(message:string){asked.push(message);return confirmAnswer;},
  arguments:[{issue:{...issueTemplate,pdfTitle},choose(choice:PdfIdentityChoice,title?:string){choices.push({choice,title});},openPdf:async()=>{}}],
 } as unknown as PdfIdentityWindow;
 mountPdfIdentityWindow(win);
 listeners.get('DOMContentLoaded')!({});
 const id=(name:string)=>doc.getElementById(name)!;
 return {doc,id,choices,asked,fire:(name:string)=>id(name).fire('click'),key:(value:string)=>listeners.get('keydown')!({key:value}),closes:()=>closes};
}

test('解析标题为空时「标题不符」仍可点击，并提示先填题名而不是静默失败',()=>{
 const {id,choices,fire}=harness('');
 fire('split');
 assert.deepEqual(choices,[],'空标题时不能直接拆分（新条目需要题名）');
 assert.match(id('status').textContent??'',/填写 PDF 题名/);
 assert.match(id('status').textContent??'',/PDF损坏/);
 // 填上题名后可以正常拆分
 id('pdf-title').value='Manually typed title';
 fire('split');
 assert.deepEqual(choices,[{choice:'split',title:'Manually typed title'}]);
});

test('「PDF损坏」点击后先弹确认框，取消则不删除',()=>{
 const cancelled=harness('Some title',false);
 cancelled.fire('broken');
 assert.deepEqual(cancelled.asked,['确认删除此损坏PDF？']);
 assert.deepEqual(cancelled.choices,[],'取消确认就不通知主流程');
});

test('「PDF损坏」确认后按 delete 选项返回，标题一并带回',()=>{
 const confirmed=harness('Some title',true);
 confirmed.fire('broken');
 assert.deepEqual(confirmed.asked,['确认删除此损坏PDF？']);
 assert.deepEqual(confirmed.choices,[{choice:'delete',title:'Some title'}]);
});

test('Esc 仍是保持现状，其余按钮不受影响',()=>{
 const {choices,fire,key}=harness('Some title');
 fire('match');fire('defer');fire('unknown');key('Escape');
 assert.deepEqual(choices.map(entry=>entry.choice),['match','defer','unknown','defer']);
});
