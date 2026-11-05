import type {AffiliationListEditor,AffiliationListRow} from '../../app/adapters/manual-affiliation-list.js';
import {formatCountryLabel} from '../../contracts/affiliation.js';
import type {DomDocument} from './dom-types.js';
import {requireElement} from './dom-types.js';
export function mountAffiliationList(doc:DomDocument,args:AffiliationListEditor):()=>void{
 const node=(id:string)=>requireElement(doc,id),rows=args.rows.map(row=>({...row}));let busy=false,closed=false;
 (doc as DomDocument&{title:string}).title=(args.kind==='country'?'国家列表':'机构列表')+' — '+args.title;
 node('title').textContent=args.title;node('heading').textContent=args.kind==='country'?'国家列表':'机构列表';
 const head=doc.createElement('tr');for(const label of args.kind==='country'?['编号','国家代码或名称','显示名称','操作']:['编号','机构名称','国家代码或名称','ROR','操作']){const th=doc.createElement('th');th.textContent=label;head.append(th)}node('head').append(head);
 const input=(value:string,set:(value:string)=>void)=>{const box=doc.createElement('input');box.setAttribute('type','text');box.value=value;box.disabled=busy;box.addEventListener('input',()=>set(box.value));return box};
 const setCountry=(row:AffiliationListRow,value:string)=>{if(/^[a-z]{2}$/i.test(value.trim())){row.countryCode=value.trim().toUpperCase();row.countryName=''}else{row.countryCode='';row.countryName=value}};
 const render=()=>{
  node('rows').replaceChildren();rows.forEach((row,index)=>{
   const tr=doc.createElement('tr');tr.setAttribute('data-row-parity',index%2?'odd':'even');const number=doc.createElement('td');number.textContent=String(index+1);tr.append(number);
   if(args.kind==='institution'){const name=doc.createElement('td');name.append(input(row.institutionName,value=>row.institutionName=value));tr.append(name)}
   const country=doc.createElement('td'),display=doc.createElement('td');display.textContent=formatCountryLabel(row.countryCode||null,row.countryName||null);
   country.append(input(row.countryCode||row.countryName,value=>{setCountry(row,value);display.textContent=formatCountryLabel(row.countryCode||null,row.countryName||null)}));tr.append(country);
   if(args.kind==='country')tr.append(display);else{const ror=doc.createElement('td');ror.append(input(row.rorId,value=>row.rorId=value));tr.append(ror)}
   const actions=doc.createElement('td'),remove=doc.createElement('button');remove.textContent='删除';remove.disabled=busy;remove.addEventListener('click',()=>{if(!busy){rows.splice(index,1);render()}});actions.append(remove);tr.append(actions);node('rows').append(tr);
  });node('save').disabled=busy;node('add').disabled=busy;
 };
 node('add').addEventListener('click',()=>{if(!busy){rows.push({institutionName:'',countryCode:'',countryName:'',rorId:''});render()}});
 node('save').addEventListener('click',()=>{if(busy)return;busy=true;node('status').textContent='正在保存…';render();void args.save(rows).then(result=>{if(!closed&&!result.ok)node('status').textContent=result.message}).catch(error=>{if(!closed)node('status').textContent=String(error)}).finally(()=>{busy=false;if(!closed)render()})});
 node('close').addEventListener('click',()=>args.cancel());render();return()=>{closed=true;args.cancel()};
}
