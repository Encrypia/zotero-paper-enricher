import type {AffiliationListEditor,AffiliationListRow} from '../../app/adapters/manual-affiliation-list.js';
import {allCountryOptions,countryRowValue,searchCountries} from '../country-options.js';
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
   * 国家单元格：录入 + 检索两用的下拉（combobox）。
   *
   * 规则（用户确认）：
   * - 空输入 / 聚焦：展开全部国家（约 9 行高，超出滚动）；
   * - 输入：实时过滤（中文名 / 英文名 / 两位代码）；
   * - 点选：只能用列表里的国家（不再支持自定义名称）；
   * - 回车 / 失焦：选当前高亮项，没有就取第一个匹配项；
   * - 无匹配：有原值就恢复原值，新建行则清空该行。
   */
  const countryCell = (row: AffiliationListRow, refresh?: () => void) => {
    const cell = doc.createElement('td');
    cell.className = 'country-cell';
    const box = doc.createElement('input');
    box.setAttribute('type', 'text');
    box.setAttribute('aria-label', '国家（输入中文、英文或代码检索，或从下拉选择）');
    box.setAttribute('placeholder', '输入国家名或代码，如 德 / DE / germany；不输入则列出全部');
    box.setAttribute('autocomplete', 'off');
    box.setAttribute('role', 'combobox');
    box.setAttribute('aria-expanded', 'false');
    box.value = labelOf(row);
    box.disabled = busy;

    // 修改前的值：无匹配时用它恢复。
    const originalCode = row.countryCode;
    const originalName = row.countryName;

    const suggest = doc.createElement('div');
    suggest.className = 'country-suggest';
    suggest.hidden = true;
    suggest.setAttribute('role', 'listbox');
    let matches: Array<{ code: string; label: string }> = [];
    let active = -1;

    const paint = () => {
      suggest.replaceChildren();
      if (!matches.length) {
        const empty = doc.createElement('div');
        empty.className = 'country-empty';
        empty.textContent = '没有匹配的国家';
        suggest.append(empty);
        suggest.hidden = false;
        box.setAttribute('aria-expanded', 'false');
        return;
      }
      matches.forEach((match, index) => {
        const option = doc.createElement('div');
        option.className = `country-option${index === active ? ' active' : ''}`;
        option.setAttribute('role', 'option');
        option.setAttribute('data-code', match.code);
        option.textContent = match.label;
        // mousedown + preventDefault：点候选时输入框不会先失焦。
        option.addEventListener('mousedown', event => { event.preventDefault(); choose(match); });
        suggest.append(option);
      });
      suggest.hidden = false;
      box.setAttribute('aria-expanded', 'true');
    };
    const hide = () => {
      matches = [];
      active = -1;
      suggest.replaceChildren();
      suggest.hidden = true;
      box.setAttribute('aria-expanded', 'false');
    };

    const choose = (match: { code: string; label: string }) => {
      row.countryCode = match.code;
      row.countryName = '';
      box.value = match.label;
      hide();
      refresh?.();
      node('status').textContent = `已选择 ${match.label}`;
    };

    // 无匹配：有原值就恢复，新建行则清空。
    const revertOrClear = () => {
      row.countryCode = originalCode;
      row.countryName = originalName;
      box.value = labelOf(row);
      hide();
      refresh?.();
      node('status').textContent = originalCode || originalName
        ? '未匹配到国家，已恢复原值'
        : '未匹配到国家，已清空';
    };

    const expanded = () => {
      if (busy) return;
      const text = box.value.trim();
      matches = text ? searchCountries(text, 200) : allCountryOptions();
      active = text && matches.length ? 0 : -1;
      paint();
    };

    const search = () => {
      if (busy) return;
      const text = box.value.trim();
      if (!text) { expanded(); return; }
      if (text === labelOf(row)) { hide(); return; }
      matches = searchCountries(text, 200);
      active = matches.length ? 0 : -1;
      paint();
    };

    // 回车 / 失焦：有匹配就取当前高亮或第一项。
    const accept = () => {
      if (busy) return;
      const text = box.value.trim();
      // 文字没动过就不用重选；空输入时列表是全部国家，回车取第一个。
      if (text && text === labelOf(row)) { hide(); return; }
      const picked = matches[active >= 0 ? active : 0];
      if (picked) choose(picked);
      else revertOrClear();
    };

    box.addEventListener('input', search);
    box.addEventListener('focus', expanded);
    box.addEventListener('blur', accept);
    box.addEventListener('keydown', event => {
      const key = event.key;
      if (key === 'ArrowDown') { event.preventDefault(); if (matches.length) { active = (active + 1) % matches.length; paint(); } }
      else if (key === 'ArrowUp') { event.preventDefault(); if (matches.length) { active = (active - 1 + matches.length) % matches.length; paint(); } }
      else if (key === 'Enter') { event.preventDefault(); accept(); }
      else if (key === 'Escape') { hide(); box.value = labelOf(row); }
    });
    cell.append(box, suggest);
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
