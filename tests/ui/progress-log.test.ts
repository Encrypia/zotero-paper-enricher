import test from 'node:test';import assert from 'node:assert/strict';
import {renderProgressItemLog} from '../../src/ui/dom/shared.js';
import {FakeDocument,FakeElement} from './helpers/fake-dom.js';
test('日志题名使用当前标题列精确宽度，字段是独立不截断的节点',()=>{
 const doc=new FakeDocument(),link=doc.addElement('progress-log','a'),body=doc.addElement('rows','tbody'),row=new FakeElement('tr'),title=new FakeElement('span');
 row.setAttribute('data-key','1/A');title.className='title-text';title.textContent='A very long article title — including a dash';
 Object.assign(title,{getBoundingClientRect:()=>({width:263.75})});
 row.querySelector=((selector:string)=>selector==='.title-text'?title:null) as typeof row.querySelector;
 link.querySelector=((selector:string)=>link.children.find(child=>'.'+child.className===selector)??null) as typeof link.querySelector;
 row.append(title);body.append(row);
 renderProgressItemLog(doc.asDomDocument(),'rows','1/A',title.textContent+'—参考文献\nPDF 第 4 页');
 assert.equal(link.children[0]!.style.width,'263.75px');assert.equal(link.children[0]!.textContent,title.textContent);assert.equal(link.children[1]!.textContent,'—参考文献');assert.match(link.title,/PDF 第 4 页/);
 // 计数后缀直接显示在字段后面，而不是只藏在 tooltip 里
 renderProgressItemLog(doc.asDomDocument(),'rows','1/A',title.textContent+'—参考文献\nOpenAlex 已保存 112/1124','（112/1124）');
 assert.equal(link.children[1]!.textContent,'—参考文献（112/1124）');
 assert.match(link.title,/已保存 112\/1124/);
 renderProgressItemLog(doc.asDomDocument(),'rows',null,null);assert.equal(link.hidden,true);
});
