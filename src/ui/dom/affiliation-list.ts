import type {AffiliationListEditor,AffiliationListRow} from '../../app/adapters/manual-affiliation-list.js';
import {CUSTOM_COUNTRY_SELECTION,commonCountryOptions,countryRowValue} from '../country-options.js';
import type {DomDocument} from './dom-types.js';
import {requireElement} from './dom-types.js';

const CUSTOM_LABEL = '自定义…（下拉里没有）';

export function mountAffiliationList(doc:DomDocument,args:AffiliationListEditor):()=>void{
 const node=(id:string)=>requireElement(doc,id),rows=args.rows.map(row=>({...row}));let busy=false,closed=false;
 /** 用户在下拉里选了「自定义…」的行：即使还没输入，也要把文本框留在界面上。 */
 const customRows=new Set<AffiliationListRow>();
 (doc as DomDocument&{title:string}).title=(args.kind==='country'?'国家列表':'机构列表')+' — '+args.title;
 node('title').textContent=args.title;node('heading').textContent=args.kind==='country'?'国家列表':'机构列表';
 const head=doc.createElement('tr');for(const label of args.kind==='country'?['编号','国家（下拉选择或自定义）','显示名称','操作']:['编号','机构名称','国家（下拉选择或自定义）','ROR','操作']){const th=doc.createElement('th');th.textContent=label;head.append(th)}node('head').append(head);
 const textInput=(value:string,set:(value:string)=>void)=>{const box=doc.createElement('input');box.setAttribute('type','text');box.value=value;box.disabled=busy;box.addEventListener('input',()=>set(box.value));return box};
 const option=(value:string,label:string)=>{const item=doc.createElement('option');item.value=value;item.textContent=label;return item};

 /**
  * 国家单元格：常见国家走下拉，下拉里没有的走「自定义…」并保留可编辑的名称输入框。
  *
  * 保存后再打开时，自定义名称会让下拉选中「自定义…」并把名称回填到输入框，
  * 所以用户新建的国家随时还能改；以前只有一个纯文本框，改错或想换成标准国家时
  * 没有任何可选项，看上去就像「新建的国家改不了」。
  */
 const countryCell=(row:AffiliationListRow)=>{
  const cell=doc.createElement('td');
  const state=countryRowValue(row.countryCode,row.countryName,customRows.has(row));
  const select=doc.createElement('select');
  select.setAttribute('aria-label','国家');
  select.disabled=busy;
  select.append(option('','—（未指定）'));
  const common=commonCountryOptions();
  const commonCodes=new Set(common.map(entry=>entry.code));
  for(const entry of common)select.append(option(entry.code,entry.label));
  // 数据里的代码不在常见列表里（例如历史数据的 LT）：也要能显示、保持选中，不能悄悄丢掉。
  if(state.code&&!commonCodes.has(state.code))select.append(option(state.code,`其他代码：${state.code}`));
  select.append(option(CUSTOM_COUNTRY_SELECTION,CUSTOM_LABEL));
  select.value=state.selection;
  select.addEventListener('change',()=>{
   if(busy)return;
   const picked=select.value;
   if(picked===CUSTOM_COUNTRY_SELECTION){customRows.add(row);row.countryCode='';row.countryName=row.countryName.trim();}
   else{customRows.delete(row);row.countryCode=picked;row.countryName='';}
   render();
  });
  cell.append(select);
  if(state.selection===CUSTOM_COUNTRY_SELECTION){
   const name=textInput(row.countryName,value=>{row.countryCode='';row.countryName=value;});
   name.setAttribute('placeholder','填写国家/地区名称');
   name.setAttribute('aria-label','自定义国家名称');
   cell.append(name);
  }
  return cell;
 };

 const render=()=>{
  node('rows').replaceChildren();rows.forEach((row,index)=>{
   const tr=doc.createElement('tr');tr.setAttribute('data-row-parity',index%2?'odd':'even');const number=doc.createElement('td');number.textContent=String(index+1);tr.append(number);
   if(args.kind==='institution'){const name=doc.createElement('td');name.append(textInput(row.institutionName,value=>row.institutionName=value));tr.append(name)}
   tr.append(countryCell(row));
   if(args.kind==='country'){
    // 显示名称只读：始终按「代码 → Intl 国名」或自定义名称重算，避免两处输入抢同一个值。
    const display=doc.createElement('td');display.textContent=countryRowValue(row.countryCode,row.countryName,customRows.has(row)).label;tr.append(display);
   }else{
    const ror=doc.createElement('td');ror.append(textInput(row.rorId,value=>row.rorId=value));tr.append(ror);
   }
   const actions=doc.createElement('td'),remove=doc.createElement('button');remove.textContent='删除';remove.disabled=busy;remove.addEventListener('click',()=>{if(!busy){customRows.delete(row);rows.splice(index,1);render()}});actions.append(remove);tr.append(actions);node('rows').append(tr);
  });node('save').disabled=busy;node('add').disabled=busy;
 };
 node('add').addEventListener('click',()=>{if(busy)return;const row:AffiliationListRow={institutionName:'',countryCode:'',countryName:'',rorId:''};rows.push(row);customRows.add(row);render()});
 node('save').addEventListener('click',()=>{if(busy)return;busy=true;node('status').textContent='正在保存…';render();void args.save(rows).then(result=>{if(!closed&&!result.ok)node('status').textContent=result.message}).catch(error=>{if(!closed)node('status').textContent=String(error)}).finally(()=>{busy=false;if(!closed)render()})});
 node('close').addEventListener('click',()=>args.cancel());render();return()=>{closed=true;args.cancel()};
}
