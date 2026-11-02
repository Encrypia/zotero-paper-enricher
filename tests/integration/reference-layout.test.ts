import assert from 'node:assert/strict';import test from 'node:test';
import {pageLines,parseReferenceLayout,referenceHeading,type PdfLine} from '../../src/app/reference-layout.js';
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
test('ACS方块标题、References and links、章节编号和德文标题均识别',()=>{
 for(const title of ['■ REFERENCES','References and links','16. References','Literaturverzeichnis','参考文献'])assert.equal(referenceHeading(title),true,title);
 assert.equal(referenceHeading('We discuss references and links in this section'),false);
 const layout=parseReferenceLayout([[line('1. Introduction',50,800),line('Text in 2020.',50,780),line('■ REFERENCES',50,750),line('(1) Bliokh, K. Y.; Aiello, A. Beam shifts. 2013.',50,730),line('(2) Artmann, K. Lateral displacement. 1948.',50,710)]]);
 assert.equal(layout.complete,true);assert.deepEqual(layout.references.map(ref=>ref.number),[1,2]);assert.match(layout.references[0]!.text,/Bliokh/);assert.doesNotMatch(layout.references[0]!.text,/Introduction/);
});
test('无标题的APL上标编号紧贴作者时按书目识别，避开正文与公式',()=>{
 const layout=parseReferenceLayout([[line('1. Introduction',50,800),line('A discussion in 2020, before the bibliography.',50,780),line('2. Methods',50,760),line('1 x + y = 2020',50,740),line('¹I. Newton, Opticks (Dover, New York, 1952).',50,300),line('2F. Goos and H. Hänchen, Ann. Phys. 1, 333 (1947).',50,280),line('3K. Artmann, Ann. Phys. 2, 87 (1948).',50,260)]]);
 assert.equal(layout.complete,true);assert.deepEqual(layout.references.map(ref=>ref.number),[1,2,3]);assert.match(layout.references[0]!.text,/Newton/);
});
test('独立行的DOI不被误当成第10条参考文献，跨行DOI保留',()=>{
 const layout=parseReferenceLayout([[line('References',50,750),line('1. A reference article',50,730),line('10.1002/andp.19474360704',50,710),line('2. Another article 1948',50,690)]]);
 assert.equal(layout.complete,true);assert.deepEqual(layout.references[0]!.dois,['10.1002/andp.19474360704']);assert.equal(layout.references.length,2);
});
test('无标题且只有正文数字不宣称编号完整，无文字层给出OCR原因',()=>{
 const layout=parseReferenceLayout([[line('1. Introduction',50,800),line('This work was published in 2020.',50,780),line('2. Methods',50,760)]]);assert.equal(layout.complete,false);assert.equal(layout.references.length,0);
 assert.match(parseReferenceLayout([[]]).note,/OCR/);
});
test('跨行页码284.不会变成第284条导致后续编号全部丢失',()=>{
 const layout=parseReferenceLayout([[line('■ REFERENCES',50,750),line('(1) Zhang, W. Photonic biosensor. 2008, 131, 279−',50,730),line('284.',50,710),line('(2) Another author. Paper. 2010.',50,690)]]);assert.equal(layout.complete,true);assert.deepEqual(layout.references.map(ref=>ref.number),[1,2]);assert.match(layout.references[0]!.text,/279− 284/);
});
test('文前References and links结束后遇到Introduction不把正文接入最后条目',()=>{
 const layout=parseReferenceLayout([[line('References and links',50,750),line('1. Newton, I. Opticks. 1952.',50,730),line('2. Artmann, K. Another work. 1948.',50,710),line('1. Introduction',50,690),line('This body paragraph mentions the year 2020.',50,670)]]);assert.equal(layout.complete,true);assert.equal(layout.references.length,2);assert.doesNotMatch(layout.references[1]!.text,/Introduction|body paragraph/);
});
test('作者年份式参考文献中的卷期(1),16不被识别为第1条',()=>{
 const layout=parseReferenceLayout([[line('References',50,750),line('Retra, K., Irth, H., 2011. A biosensor paper. Journal 7',50,730),line('(1), 16.',50,710),line('Reyes, P. I., 2013. Another paper. Journal 4, 2.',50,690)]]);assert.equal(layout.complete,false);assert.equal(layout.references.length,0);assert.match(layout.note,/作者—年份/);
});
