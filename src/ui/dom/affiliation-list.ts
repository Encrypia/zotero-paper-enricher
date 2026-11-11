import type {AffiliationListEditor,AffiliationListRow} from '../../app/adapters/manual-affiliation-list.js';
import {formatCountryLabel} from '../../contracts/affiliation.js';
import {countryRowValue,resolveCountryText,searchCountries} from '../country-options.js';
import type {DomDocument} from './dom-types.js';
import {requireElement} from './dom-types.js';

export function mountAffiliationList(doc:DomDocument,args:AffiliationListEditor):()=>void{
 const node=(id:string)=>requireElement(doc,id),rows=args.rows.map(row=>({...row}));let busy=false,closed=false;
 (doc as DomDocument&{title:string}).title=(args.kind==='country'?'国家列表':'机构列表')+' — '+args.title;
 node('title').textContent=args.title;node('heading').textContent=args.kind==='country'?'国家列表':'机构列表';
 const head=doc.createElement('tr');
 for(const label of args.kind==='country'?['编号','国家（输入中文或代码检索，或从下拉选择）','操作']:['编号','机构名称','国家（输入中文或代码检索）','ROR','操作']){const th=doc.createElement('th');th.textContent=label;head.append(th)}
 node('head').append(head);
 const textInput=(value:string,set:(value:string)=>void)=>{const box=doc.createElement('input');box.setAttribute('type','text');box.value=value;box.disabled=busy;box.addEventListener('input',()=>set(box.value));return box};
 const labelOf=(row:AffiliationListRow)=>{const value=countryRowValue(row.countryCode,row.countryName);return value.code?value.label:value.name;};

 /**
  * 国家单元格：输入 + 检索两用的下拉（combobox）。
  *
  * 输入就会弹出匹配的国家（输入「德」列出「德国（DE）」，输入 `DE` 或 `germ` 同样能找到）；
  * 下拉里始终多一项「使用自定义名称」，所以**按回车一定会有反应**：
  * 有匹配就用第一项，没有匹配就存成自定义名称，并把结果显示在状态行。
  */
 const countryCell=(row:AffiliationListRow,refresh?:()=>void)=>{
  const cell=doc.createElement('td');cell.className='country-cell';
  const box=doc.createElement('input');
  box.setAttribute('type','text');
  box.setAttribute('aria-label','国家（输入中文或代码检索，或从下拉选择）');
  box.setAttribute('placeholder','输入国家名或代码，如 德 / DE；也可直接输入自定义名称');
  box.setAttribute('autocomplete','off');
  box.setAttribute('role','combobox');
  box.setAttribute('aria-expanded','false');
  box.value=labelOf(row);box.disabled=busy;
  const suggest=doc.createElement('div');
  suggest.className='country-suggest';suggest.hidden=true;suggest.setAttribute('role','listbox');
  type Suggestion={code:string;label:string;custom?:boolean};
  let matches:Suggestion[]=[];let active=-1;
  const paint=()=>{
   suggest.replaceChildren();
   matches.forEach((match,index)=>{
    const option=doc.createElement('div');
    option.className=`country-option${index===active?' active':''}${match.custom?' custom':''}`;
    option.setAttribute('role','option');
    option.setAttribute('data-code',match.code);
    if(match.custom)option.setAttribute('data-custom','true');
    option.textContent=match.label;
    // mousedown + preventDefault：点候选时输入框不会先失焦，选择过程不会被打断。
    option.addEventListener('mousedown',event=>{event.preventDefault();choose(match);});
    suggest.append(option);
   });
   suggest.hidden=!matches.length;
   box.setAttribute('aria-expanded',String(matches.length>0));
  };
  const choose=(match:Suggestion)=>{
   if(match.custom){row.countryCode='';row.countryName=box.value.trim();}
   else{row.countryCode=match.code;row.countryName='';}
   box.value=match.custom?row.countryName:match.label;
   matches=[];active=-1;paint();refresh?.();
   node('status').textContent=row.countryName?`已使用自定义国家名称：${row.countryName}`:`已选择 ${box.value}`;
  };
  const search=()=>{
   if(busy)return;
   const text=box.value.trim();
   if(!text||text===labelOf(row)){matches=[];active=-1;paint();return}
   const found: Suggestion[]=searchCountries(text).map(option=>({code:option.code,label:option.label}));
   // 下拉里永远补一项自定义名称：这样「输入了不一样的国家」按回车也有明确结果。
   matches=found.some(option=>option.label===text)?found:[...found,{code:'',label:`使用自定义名称：${text}`,custom:true}];
   active=0;
   paint();
  };

  const commit=()=>{
   if(busy)return;
   const resolved=resolveCountryText(box.value);
   row.countryCode=resolved.code;row.countryName=resolved.name;
   box.value=resolved.code?formatCountryLabel(resolved.code,null):resolved.name;
   matches=[];active=-1;paint();refresh?.();
   node('status').textContent=row.countryName?`已使用自定义国家名称：${row.countryName}`:row.countryCode?`已选择 ${box.value}`:'';
  };
  box.addEventListener('input',search);
  box.addEventListener('focus',search);
  box.addEventListener('blur',commit);
  box.addEventListener('keydown',event=>{
   const key=event.key;
   if(key==='ArrowDown'){event.preventDefault();if(matches.length){active=(active+1)%matches.length;paint()}}
   else if(key==='ArrowUp'){event.preventDefault();if(matches.length){active=(active-1+matches.length)%matches.length;paint()}}
   else if(key==='Enter'){event.preventDefault();const picked=matches[active>=0?active:0];if(picked)choose(picked);else commit()}
   else if(key==='Escape'){matches=[];active=-1;paint();box.value=labelOf(row)}
  });
  cell.append(box,suggest);
  return cell;
 };

 const render=()=>{
  node('rows').replaceChildren();rows.forEach((row,index)=>{
   const tr=doc.createElement('tr');tr.setAttribute('data-row-parity',index%2?'odd':'even');
   const number=doc.createElement('td');number.textContent=String(index+1);tr.append(number);
   if(args.kind==='institution'){const name=doc.createElement('td');name.append(textInput(row.institutionName,value=>row.institutionName=value));tr.append(name)}
   if(args.kind==='country'){
    // 输入框本身就是显示：输完即规范化（代码 → Intl 国名，或自定义名称），所以只留一列。
    tr.append(countryCell(row));
   }else{
    tr.append(countryCell(row));
    const ror=doc.createElement('td');ror.append(textInput(row.rorId,value=>row.rorId=value));tr.append(ror);
   }
   const actions=doc.createElement('td'),remove=doc.createElement('button');remove.textContent='删除';remove.disabled=busy;
   remove.addEventListener('click',()=>{if(!busy){rows.splice(index,1);render()}});
   actions.append(remove);tr.append(actions);node('rows').append(tr);
  });node('save').disabled=busy;node('add').disabled=busy;
 };
 node('add').addEventListener('click',()=>{if(busy)return;rows.push({institutionName:'',countryCode:'',countryName:'',rorId:''});render()});
 node('save').addEventListener('click',()=>{if(busy)return;busy=true;node('status').textContent='正在保存…';render();void args.save(rows).then(result=>{if(!closed&&!result.ok)node('status').textContent=result.message}).catch(error=>{if(!closed)node('status').textContent=String(error)}).finally(()=>{busy=false;if(!closed)render()})});
 node('close').addEventListener('click',()=>args.cancel());render();return()=>{closed=true;args.cancel()};
}
