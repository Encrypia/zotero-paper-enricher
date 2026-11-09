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
 for(const label of args.kind==='country'?['编号','国家（输入中文或代码搜索）','显示名称','操作']:['编号','机构名称','国家（输入中文或代码搜索）','ROR','操作']){const th=doc.createElement('th');th.textContent=label;head.append(th)}
 node('head').append(head);
 const textInput=(value:string,set:(value:string)=>void)=>{const box=doc.createElement('input');box.setAttribute('type','text');box.value=value;box.disabled=busy;box.addEventListener('input',()=>set(box.value));return box};
 const labelOf=(row:AffiliationListRow)=>{const value=countryRowValue(row.countryCode,row.countryName);return value.code?value.label:value.name;};

 /**
  * 国家单元格：一个可搜索的输入框 + 下方候选列表。
  *
  * 原来用的是原生 `<select>`：在 Zotero 的 chrome 窗口里不好用（列表很长只能滚动找），
  * 也没法按中文名搜。现在直接输入即可筛选——输入「德」会列出「德国（DE）」，
  * 输入 `DE` 或 `germ` 同样能找到；回车或点一下就用它，输入框留下规范写法。
  * 下拉里没有的国家照旧可以自由输入，存成自定义名称，随时还能再改。
  */
 const countryCell=(row:AffiliationListRow,refresh?:()=>void)=>{
  const cell=doc.createElement('td');cell.className='country-cell';
  const box=doc.createElement('input');
  box.setAttribute('type','text');
  box.setAttribute('aria-label','国家（输入中文或代码搜索）');
  box.setAttribute('placeholder','输入国家名或代码，如 德 / DE');
  box.setAttribute('autocomplete','off');
  box.value=labelOf(row);box.disabled=busy;
  const suggest=doc.createElement('div');
  suggest.className='country-suggest';suggest.hidden=true;suggest.setAttribute('role','listbox');
  let matches:ReturnType<typeof searchCountries>=[];let active=-1;
  const paint=()=>{
   suggest.replaceChildren();
   matches.forEach((match,index)=>{
    const option=doc.createElement('div');
    option.className=index===active?'country-option active':'country-option';
    option.setAttribute('role','option');option.setAttribute('data-code',match.code);
    option.textContent=match.label;
    // mousedown + preventDefault：点候选时输入框不会先失焦，选择过程不会被打断。
    option.addEventListener('mousedown',event=>{event.preventDefault();choose(match.code,match.label);});
    suggest.append(option);
   });
   suggest.hidden=!matches.length;
  };
  const choose=(code:string,label:string)=>{
   row.countryCode=code;row.countryName='';box.value=label;
   matches=[];active=-1;paint();refresh?.();
  };
  const search=()=>{
   if(busy)return;
   const text=box.value.trim();
   // 输入框里还是当前国家的规范写法时不必弹候选。
   if(!text||text===labelOf(row)){matches=[];active=-1;paint();return}
   matches=searchCountries(text);active=matches.length?0:-1;paint();
  };
  /** 归一化输入：能对上国家就存代码，否则原样当自定义名称。 */
  const commit=()=>{
   if(busy)return;
   const resolved=resolveCountryText(box.value);
   row.countryCode=resolved.code;row.countryName=resolved.name;
   box.value=resolved.code?formatCountryLabel(resolved.code,null):resolved.name;
   matches=[];active=-1;paint();refresh?.();
  };
  box.addEventListener('input',search);
  box.addEventListener('focus',search);
  box.addEventListener('blur',commit);
  box.addEventListener('keydown',event=>{
   const key=event.key;
   if(key==='ArrowDown'){event.preventDefault();if(matches.length){active=(active+1)%matches.length;paint()}}
   else if(key==='ArrowUp'){event.preventDefault();if(matches.length){active=(active-1+matches.length)%matches.length;paint()}}
   else if(key==='Enter'){event.preventDefault();const picked=matches[active>=0?active:0];if(picked)choose(picked.code,picked.label);else commit()}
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
    // 显示名称只读：始终按「代码 → Intl 国名」或自定义名称重算，避免两处输入抢同一个值。
    const display=doc.createElement('td');display.textContent=countryRowValue(row.countryCode,row.countryName).label;
    tr.append(countryCell(row,()=>{display.textContent=countryRowValue(row.countryCode,row.countryName).label}));
    tr.append(display);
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
