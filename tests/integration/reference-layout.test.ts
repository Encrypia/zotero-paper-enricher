import assert from 'node:assert/strict';import test from 'node:test';
import {pageLines,parseReferenceLayout,type PdfLine} from '../../src/app/reference-layout.js';
import {reconcileReferenceDois,createReferenceDoiMatcher} from '../../src/app/adapters/reference-matcher.js';
import {createFakeHttp} from '../modules/citations/helpers.js';
import {createMockJobContext,fixtureIdentity} from '../../src/contracts/mocks/index.js';
const line=(text:string,left:number,top:number,page=1):PdfLine=>({text,left,right:left+240,top,bottom:top-10,height:10,page,width:600});
test('字符坐标恢复双栏顺序并跨行合并，编号缺失保留不完整',()=>{
 const heading={...line('References',50,780),right:140};
 const layout=parseReferenceLayout([[heading,line('[1] First reference long title',50,760),line('2016 continued details 2021.',50,746),line('[2] Second reference long title',50,720),line('[3] Third reference long title',330,760),line('additional details',330,746),line('[4] Last reference 2020.',330,720)]]);
 assert.equal(layout.complete,true);assert.deepEqual(layout.references.map(r=>r.number),[1,2,3,4]);assert.match(layout.references[0]!.text,/continued details/);
 assert.equal(parseReferenceLayout([[heading,line('[1] First',50,760),line('[3] Gap',50,740)]]).complete,false);
 const chars=[... '[1] Paper'].map((c,i)=>({c,rect:[i*5,100,i*5+5,110],fontSize:10,lineBreakAfter:i===8}));assert.equal(pageLines({viewBox:[0,0,600,800],chars},0)[0]?.text,'[1] Paper');
});
test('PDF DOI与API DOI冲突拒绝；长题名可唯一匹配，缺DOI编号留null',()=>{
 const refs=[{number:1,text:'An exceptionally specific reference title 2020',dois:[]},{number:2,text:'A paper with no identifiable DOI',dois:[]},{number:3,text:'Another sufficiently specific reference title 2021',dois:['10.9000/wrong']}];
 const c=[{doi:'10.9000/first',title:'An exceptionally specific reference title',year:2020},{doi:'10.9000/right',title:'Another sufficiently specific reference title',year:2021}];
 const r=reconcileReferenceDois(refs,c,['10.9000/first','10.9000/right','10.9000/wrong']);assert.deepEqual(r.doiList,['10.9000/first',null,null]);assert.equal(r.conflicts,1);assert.ok(r.unmatchedApiDois.includes('10.9000/right'));
 assert.equal(reconcileReferenceDois([{number:1,text:refs[0]!.text.replace('2020','2019'),dois:[]}],c,[]).doiList[0],null);
});
test('真实HTTP适配器路径：按题名与API核对，不将检索第一名盲填到编号',async()=>{
 const {client}=createFakeHttp(url=>({body:url.includes('query.bibliographic')?{message:{items:[{DOI:'10.9000/match',title:['A sufficiently long and exact title for validation'],issued:{'date-parts':[[2020]]}},{DOI:'10.9000/bad',title:['Different paper']} ]}}:{message:{DOI:'10.1234/example.2026',reference:[]}}}));
 const match=await createReferenceDoiMatcher({http:client,delayMs:0})(fixtureIdentity(),[{number:1,text:'A sufficiently long and exact title for validation. 2020',dois:[]},{number:2,text:'Unable to resolve',dois:[]}],[],createMockJobContext());assert.deepEqual(match.doiList,['10.9000/match',null]);
});
