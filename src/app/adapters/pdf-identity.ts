import type {RuntimeZotero,RuntimeItem} from '../runtime.js';
import type {StorageService} from '../../contracts/storage.js';
import type {WorkIdentity,ItemRef} from '../../contracts/identity.js';
import type {AttachmentRef} from '../../contracts/fulltext.js';
import type {JobContext} from '../../contracts/jobs.js';
import type {FulltextGateway} from '../../modules/fulltext/index.js';
import type {ReferenceLayout} from '../reference-layout.js';
import {TaskCancelledError} from '../../core/cancellation.js';
import type {PdfIssueStore} from './pdf-issues.js';
import {createPdfIdentityPrompt,type PdfIdentityPrompt} from './pdf-identity-dialog.js';
import {createPdfVerificationRecorder,pdfModifiedTime,readPdfVerified,readPreferredPdf,usablePdfTitle} from './pdf-verification.js';
import type {PdfConfirmationQueue} from '../pdf-confirmation-queue.js';
import type {PdfIdentityAnswer} from './pdf-identity-dialog.js';
export function createPdfMismatchHandler(zotero:RuntimeZotero,storage:StorageService,issues?:PdfIssueStore){
 return async(attachment:AttachmentRef,identity:WorkIdentity,title:string,doi:string|null,ctx:JobContext)=>{
  if(ctx.signal.aborted)throw new TaskCancelledError();
  if(!usablePdfTitle(title))return 'PDF 元数据未提供可用题名，尚未核实对应关系';
  if(issues&&identity.item){issues.writeVerified?.(identity.item,null);issues.write(identity.item,{attachment,itemTitle:identity.title??'',itemDoi:identity.doi,pdfTitle:title,pdfDoi:doi,checkedAt:ctx.now()});return 'PDF 标题与条目不符；点击全文列 * 查看并拆分';}
  if((ctx as JobContext&{paperEnricherPdfMismatchTest?:string}).paperEnricherPdfMismatchTest==='cancel')return `PDF 标题与条目不符，测试未确认拆分；PDF 题名：${title}`;
  const win=zotero.getMainWindow?.() as unknown as {confirm(message:string):boolean};
  const approved=win?.confirm(`PDF 标题与文献条目不一致。\n\n文献：${identity.title??''}\nPDF：${title}\n\n是否拆成两个条目？\n确认后将创建以 PDF 题名命名的新条目，并把这个 PDF 移到新条目下；原文献资料保留。`);
  if(ctx.signal.aborted)throw new TaskCancelledError();
  if(!approved)return 'PDF 标题不符，用户取消拆分，未执行后续提取';
  if(!identity.item||!storage.splitMismatchedPdf)return 'PDF 标题不符，拆分通道不可用，未执行后续提取';
  const result=await storage.splitMismatchedPdf({item:identity.item,attachment,pdfTitle:title,pdfDoi:doi,expectedTitle:identity.title??'',userConfirmed:true},ctx);
  return result.value?'已按用户确认拆分为两个条目，原条目不再使用该 PDF':result.note??result.error?.message??'PDF 拆分未完成，未执行后续提取';
 };
}
export type PdfHeaderReader=(attachment:AttachmentRef,ctx:JobContext,identity?:WorkIdentity,headerOnly?:boolean)=>Promise<ReferenceLayout>;
export function createPdfIdentityWorkflow(zotero:RuntimeZotero,storage:StorageService,base:FulltextGateway,read:PdfHeaderReader,issues?:PdfIssueStore,ask:PdfIdentityPrompt=createPdfIdentityPrompt(zotero),queue?:PdfConfirmationQueue){
 const readIssue=async(item:ItemRef)=>{
  const issue=issues?.read(item);if(!issue)return null;
  if(!usablePdfTitle(issue.pdfTitle)){issues?.write(item,null);return null;}
  const parent=await zotero.Items?.getByLibraryAndKeyAsync(item.libraryId,item.itemKey);
  const pdf=await zotero.Items?.getByLibraryAndKeyAsync(issue.attachment.libraryId,issue.attachment.itemKey) as (RuntimeItem&{parentID?:number})|false|undefined;
  const doi=String(parent&&parent.getField('DOI')||'').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').toLowerCase();
  if(!parent||!pdf||(pdf.parentID??pdf.parentItemID)!==parent.id||String(parent.getField('title'))!==issue.itemTitle||doi!==(issue.itemDoi??'').toLowerCase()||!await pdf.fileExists()){issues?.write(item,null);return null;}
  return issue;
 };
 const applyAnswer=async(item:ItemRef,issue:import('./pdf-issues.js').PdfIdentityIssue,answer:PdfIdentityAnswer,ctx:JobContext)=>{
  const before=await pdfModifiedTime(zotero,issue.attachment);
  const choice=typeof answer==='string'?answer:answer.choice;
  const manualTitle=typeof answer==='object'?answer.pdfTitle.trim():null;
  if(ctx.signal.aborted)throw new TaskCancelledError();
  if(choice==='defer')return {ok:false,message:'PDF 稍后处理，保留待确认状态'};
  if(choice==='unknown')return {ok:false,message:'PDF 对应关系尚未确认，保留 *，下次抓取时重新核验'};
  const identity=(await storage.resolveIdentity(item,ctx)).value;
  const pdf=await zotero.Items?.getByLibraryAndKeyAsync(issue.attachment.libraryId,issue.attachment.itemKey) as (RuntimeItem&{parentID?:number})|false|undefined;
  const parent=await zotero.Items?.getByLibraryAndKeyAsync(item.libraryId,item.itemKey);
  if(!identity||!pdf||!parent||(pdf.parentID??pdf.parentItemID)!==parent.id||(identity.title??'')!==issue.itemTitle||(identity.doi??'').toLowerCase()!==(issue.itemDoi??'').toLowerCase()||before!==await pdfModifiedTime(zotero,issue.attachment))return {ok:false,message:'确认期间条目或 PDF 已变化，请重新核验'};
  if(choice==='match'){
   if(!issues)return {ok:false,message:'确认状态保存通道不可用'};
   await createPdfVerificationRecorder(zotero,issues)(issue.attachment,identity,ctx);
   return {ok:await readPdfVerified(zotero,issues,item),message:'已由用户确认 PDF 对应当前条目'};
  }
  if(choice==='delete'){
   // 用户判定 PDF 损坏：移到回收站（可撤销），并清掉核对记录，让下次补全重新取全文。
   const trash=zotero.Items?.trashTx;
   if(!trash)return {ok:false,message:'当前 Zotero 不支持删除附件，请从附件里手动删除损坏的 PDF'};
   try{await trash.call(zotero.Items,[pdf.id]);}catch(error){return {ok:false,message:`删除损坏 PDF 失败：${(error as Error)?.message??String(error)}`};}
   if(await pdf.fileExists())return {ok:false,message:'删除损坏 PDF 失败，文件仍在；请从 Zotero 附件里手动删除'};
   issues?.write(item,null);issues?.writeVerified?.(item,null);
   return {ok:false,message:'已把损坏的 PDF 移到回收站；下次补全会重新获取全文'};
  }
  const pdfTitle=manualTitle??issue.pdfTitle;
  if(!(manualTitle!==null?pdfTitle.length>0:usablePdfTitle(pdfTitle))||!storage.splitMismatchedPdf)return {ok:false,message:'PDF 题名或拆分通道不可用，保留 *'};
  const result=await storage.splitMismatchedPdf({item,attachment:issue.attachment,pdfTitle,pdfDoi:issue.pdfDoi,expectedTitle:issue.itemTitle,userConfirmed:true},ctx);
  if(result.value){issues?.write(item,null);issues?.writeVerified?.(item,null);}
  return {ok:!!result.value,createdItems:result.value?[result.value]:[],message:result.value?'已将 PDF 移出原条目，独立建立文献条目':result.note??result.error?.message??'PDF 拆分未完成'};
 };
 const decide=async(item:ItemRef,issue:import('./pdf-issues.js').PdfIdentityIssue,ctx:JobContext)=>applyAnswer(item,issue,await ask(issue,ctx),ctx);
 const resolveIssue=async(item:ItemRef,ctx:JobContext)=>{
  const issue=await readIssue(item);if(!issue)return {ok:false,message:'异常已失效，请重新核对 PDF'};
  return decide(item,issue,ctx);
 };
 const verifyItem=async(item:ItemRef,ctx:JobContext):Promise<{ok:boolean;message:string;hasPdf:boolean;pending?:boolean;createdItems?:ItemRef[]}>=>{
  const pdfs=(await base.listLocalAttachments(item)).filter(a=>a.fileExists&&(a.contentType??'').toLowerCase()==='application/pdf');
  if(!pdfs.length)return {ok:true,message:'',hasPdf:false};
  if(issues&&await readPdfVerified(zotero,issues,item))return {ok:true,message:'PDF 对应关系已确认',hasPdf:true};
  const identity=(await storage.resolveIdentity(item,ctx)).value;if(!identity)return {ok:false,message:'条目身份无法核实，未读取 PDF',hasPdf:true};
  /**
   * 多条 PDF：按附件顺序逐份核对首页题名/DOI，找到匹配的那份就把它记为正文。
   *
   * 最佳附件不一定就是正文（可能是 SI、审稿回复或另一篇文献）。首份不符时继续试后面的，
   * 只有全部不符才把第一份放进人工确认，不再逼用户为此拆分。
   */
  let fallback:{attachment:AttachmentRef;result:ReferenceLayout}|null=null;
  for(const candidate of pdfs){
   if(ctx.signal.aborted)throw new TaskCancelledError();
   let result:ReferenceLayout;
   try{result=await read(candidate.attachment,ctx,identity,true);}
   catch(error){if(ctx.signal.aborted)throw new TaskCancelledError();result={references:[],complete:false,pagesRead:0,note:'',identityMatched:false,identityNote:'PDF 无法自动核验，请人工查阅'};}
   if(result.identityMatched===true){
    // 前一份若被记成异常（onMismatch），这里用匹配结果覆盖掉。
    issues?.write(item,null);
    return {ok:true,message:result.identityNote??'',hasPdf:true};
   }
   if(!fallback)fallback={attachment:candidate.attachment,result};
  }
  const failed=fallback!;
  issues?.writeVerified?.(item,null);
  const issue=await readIssue(item)??{attachment:failed.attachment,itemTitle:identity.title??'',itemDoi:identity.doi,pdfTitle:failed.result.documentTitle??'',pdfDoi:null,checkedAt:ctx.now()};
  if(queue){
   // 补全不等用户：记下待确认状态就继续跑，窗口由队列一个一个弹。
   if(issues)issues.write(item,issue);
   const {queued,position}=queue.enqueue({
    id:`${item.libraryId}/${item.itemKey}|${issue.attachment.libraryId}/${issue.attachment.itemKey}|${issue.pdfTitle}`,
    item,issue,
    apply:(answer,taskCtx)=>applyQueued(item,issue,answer,taskCtx),
   });
   return {ok:false,hasPdf:true,pending:true,message:queued?`PDF 待人工确认，已加入确认队列（第 ${position} 位，不影响后面的条目）`:'PDF 待人工确认，已在确认队列中'};
  }
  const decision=await decide(item,issue,ctx);
  return settleDecision(item,issue,decision,ctx);
 };
 /** 确认结果应用完后，若 PDF 已移走就重新核对一次。 */
 const settleDecision=async(item:ItemRef,issue:import('./pdf-issues.js').PdfIdentityIssue,decision:{ok:boolean;message:string;createdItems?:ItemRef[]},ctx:JobContext):Promise<{ok:boolean;message:string;hasPdf:boolean;createdItems?:ItemRef[]}>=>{
  const stillAttached=(await base.listLocalAttachments(item)).some(a=>a.fileExists&&a.contentType==='application/pdf'&&a.attachment.itemKey===issue.attachment.itemKey);
  if(decision.ok&&!stillAttached){const next=await verifyItem(item,ctx);return {...next,createdItems:[...(decision.createdItems??[]),...(next.createdItems??[])],message:[decision.message,next.message].filter(Boolean).join('；')};}
  return {...decision,hasPdf:stillAttached};
 };
 const applyQueued=async(item:ItemRef,issue:import('./pdf-issues.js').PdfIdentityIssue,answer:PdfIdentityAnswer,ctx:JobContext)=>settleDecision(item,issue,await applyAnswer(item,issue,answer,ctx),ctx);
 const guardExtract=async(attachment:AttachmentRef,maxPages:number|null,ctx:JobContext)=>{
  /**
   * 未勾选「全文」时不比对 PDF 身份，但仍允许从本地 PDF 抽摘要：
   * 这里只做附件存在性/类型检查，不读首页题名、不写核实记录。
   */
  if(ctx.skipPdfIdentity){
   const pdf=await zotero.Items?.getByLibraryAndKeyAsync(attachment.libraryId,attachment.itemKey) as RuntimeItem|false|undefined;
   if(!pdf||pdf.deleted||pdf.attachmentContentType!=='application/pdf')return null;
   try{if(!await pdf.fileExists())return null}catch{return null}
   if(ctx.signal.aborted)return null;
   return base.extractPdfText(attachment,maxPages);
  }
  const pdf=await zotero.Items?.getByLibraryAndKeyAsync(attachment.libraryId,attachment.itemKey) as (RuntimeItem&{parentID?:number})|false|undefined;
  const parentId=pdf&&(pdf.parentID??pdf.parentItemID);if(!parentId)return null;const found=await zotero.Items?.getAsync(parentId);const parent=Array.isArray(found)?found[0]:found;if(!parent)return null;
  const ref={libraryId:parent.libraryID,itemKey:parent.key};
  const check=await verifyItem(ref,ctx);
  if(!check.ok||!check.hasPdf||ctx.signal.aborted)return null;
  /**
   * 核对可能把正文换到另一份附件（例如第一份是 SI）。本次拿到的是旧候选时不读取，
   * 让调用方下一轮按已核实的正文重试，避免把 SI 或别的 PDF 当成正文抽文本。
   */
  const preferred=issues?await readPreferredPdf(zotero,issues,ref):null;
  if(preferred&&(preferred.libraryId!==attachment.libraryId||preferred.itemKey!==attachment.itemKey))return null;
  const current=await zotero.Items?.getByLibraryAndKeyAsync(attachment.libraryId,attachment.itemKey) as (RuntimeItem&{parentID?:number})|false|undefined;
  if(!current||(current.parentID??current.parentItemID)!==parentId)return null;
  return base.extractPdfText(attachment,maxPages);
 };
 return {verifyItem,guardExtract,readIssue,resolveIssue};
}
