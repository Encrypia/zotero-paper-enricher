import assert from 'node:assert/strict';
import test from 'node:test';
import {bindNativeFulltextMenu} from '../../src/app/adapters/native-fulltext-menu.js';
import type {JobContext} from '../../src/contracts/jobs.js';
import type {RuntimeItem,RuntimeZotero} from '../../src/app/runtime.js';
import type {InstitutionAccess} from '../../src/ui/institution-access.js';

const fakeItem=(key:string,itemType:string,fields:Record<string,string>={}):RuntimeItem=>({
 libraryID:1,
 key,
 itemType,
 getField:(name:string)=>fields[name]??'',
 getAttachments:()=>[],
 loadDataType:async()=>undefined,
 deleted:false,
} as unknown as RuntimeItem);

test('原生菜单将期刊条目交给共用流程，其他类型和显式选项保留原入口',async()=>{
 const journal=fakeItem('JOURNAL','journalArticle',{DOI:'10.1000/journal',title:'A journal paper'});
 const book=fakeItem('BOOK','book');
 const nativeCalls:RuntimeItem[][]=[];
 const original=async(items:RuntimeItem[],_options?:unknown)=>{nativeCalls.push(items)};
 const attachments={addAvailableFiles:original};
 const z={Attachments:attachments} as unknown as RuntimeZotero;
 const sharedCalls:unknown[]=[];
 const access={ensureFulltext:async(ref,ctx,position)=>{
  sharedCalls.push({ref,aborted:ctx.signal.aborted,position});
  return {ok:true,added:true,message:'已保存'};
 }} satisfies Pick<InstitutionAccess,'ensureFulltext'>;
 const dispose=bindNativeFulltextMenu(z,access as InstitutionAccess,(jobId,signal)=>({jobId,signal}) as JobContext);
 await attachments.addAvailableFiles([journal,book]);
 await attachments.addAvailableFiles([journal],{methods:['oa']});
 assert.deepEqual(sharedCalls,[{ref:{libraryId:1,itemKey:'JOURNAL'},aborted:false,position:{number:1,total:1}}]);
 assert.deepEqual(nativeCalls,[[book],[journal]]);
 dispose();
 assert.equal(attachments.addAvailableFiles,original);
});
