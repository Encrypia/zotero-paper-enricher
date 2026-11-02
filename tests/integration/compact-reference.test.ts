import assert from 'node:assert/strict';import test from 'node:test';
import {compactReferenceMatches,parseCompactReference} from '../../src/app/adapters/compact-reference.js';
import {reconcileReferenceDois,createReferenceDoiMatcher,type ReferenceCandidate} from '../../src/app/adapters/reference-matcher.js';
import {createFakeHttp} from '../modules/citations/helpers.js';
import {createMockJobContext,fixtureIdentity} from '../../src/contracts/mocks/index.js';
const text='F. Goos and H. Hänchen, Ann. Phys. (Berlin) 436, 333 (1947).';
const goos:ReferenceCandidate={doi:'10.1000/goos',title:'An article title absent from the printed reference',year:1947,authors:['Goos','Hänchen'],journals:['Annalen der Physik'],volume:'436',firstPage:'333-346'};
test('图片中的无题名缩写按第一作者、期刊、年、卷、起页全部核对',()=>{
 assert.equal(compactReferenceMatches(text,goos),true);
 const artmann={...goos,doi:'10.1000/artmann',year:1948,authors:['Artmann'],volume:'437',firstPage:'87'};
 const result=reconcileReferenceDois([{number:1,text,dois:[]},{number:2,text:'K. Artmann, Ann. Phys. (Berlin) 437, 87 (1948).',dois:[]}],[goos,artmann],[goos.doi,artmann.doi]);assert.deepEqual(result.doiList,[goos.doi,artmann.doi]);
});
test('首字母J、期刊A/B系列、文章号前导零、跨行、Unicode作者兼容',()=>{
 const examples=[
  ['M. P. Araújo, S. De Leo, and G. Maia, Phys. Rev. A 93, 023801 (2016).',{year:2016,authors:['Araujo'],journals:['Physical Review A'],volume:'93',articleNumber:'023801'}],
  ['H. M. Lai, F. C. Cheng, and W. K. Tang, J. Opt. Soc. Am. A 3, 550 (1986).',{year:1986,authors:['Lai'],journals:['Journal of the Optical Society of America A'],volume:'3',firstPage:'550-557'}],
  ['M. Merano, A. Aiello, and J. P. Woerdman, Nat.\nPhotonics 3, 337 (2009).',{year:2009,authors:['Merano'],journals:['Nature Photonics'],volume:'3',firstPage:'337'}],
 ]as const;for(const [ref,c]of examples)assert.equal(compactReferenceMatches(ref,{...c,authors:[...c.authors],journals:[...c.journals]}),true,ref);
 assert.equal(compactReferenceMatches(examples[0][0],{...examples[0][1],authors:['Araujo'],journals:['Physical Review A'],articleNumber:'23801'}),false);
});
test('Vancouver和年份在卷前的简写也要求完整书目信息',()=>{
 assert.equal(parseCompactReference('F. Goos, Ann. Phys. 1947;436(7):333-346.')?.year,1947);
 assert.equal(compactReferenceMatches('F. Goos, Ann. Phys. 1947;436(7):333-346.',goos),true);
 assert.equal(compactReferenceMatches('F. Goos, Ann. Phys., 1947, 436, 333-346.',goos),true);
});
test('任一关键字段不同或缺失不能匹配，避免只按年/卷/页盲填',()=>{
 for(const patch of [{year:1948},{volume:'437'},{firstPage:'334'},{authors:['Artmann']},{journals:['Physical Review']},{authors:[]},{journals:[]},{firstPage:null},{volume:null}])assert.equal(compactReferenceMatches(text,{...goos,...patch}),false,JSON.stringify(patch));
});
test('多个DOI对应相同卷页作者时保留空位，PDF印出DOI与书目相矛盾也保留*依据',()=>{
 const other={...goos,doi:'10.1000/conflict'};
 assert.equal(reconcileReferenceDois([{number:1,text,dois:[]}],[goos,other],[]).conflicts,1);
 const result=reconcileReferenceDois([{number:1,text,dois:[other.doi]}],[goos],[other.doi]);assert.deepEqual(result.doiList,[null]);assert.equal(result.conflicts,1);
});
test('Crossref检索结果有标题但PDF省略标题时仍能用作者期刊卷页年核对，不盲用首条',async()=>{
 const {client}=createFakeHttp(url=>({body:url.includes('query.bibliographic')?{message:{items:[{DOI:'10.1000/bad',title:['Other article'],author:[{family:'Artmann'}],'container-title':['Annalen der Physik'],volume:'436',page:'333',issued:{'date-parts':[[1947]]}},{DOI:goos.doi,title:[goos.title],author:[{family:'Goos'}],'container-title':['Annalen der Physik'],volume:'436',page:'333-346',issued:{'date-parts':[[1947]]}}]}}:{}}));
 const result=await createReferenceDoiMatcher({http:client,delayMs:0})(fixtureIdentity(),[{number:1,text,dois:[]}],[],createMockJobContext());assert.deepEqual(result.doiList,[goos.doi]);
});
test('父文献reference字段的author字符串、journal-title和first-page也参与匹配',async()=>{
 const identity=fixtureIdentity(),doi='10.1000/hanchen';
 const {client}=createFakeHttp(url=>({body:url.includes(encodeURIComponent(identity.doi!))?{message:{DOI:identity.doi,reference:[{DOI:doi,author:'H. Hänchen','journal-title':'Ann. Phys.',volume:'436','first-page':333,year:'1947'}]}}:{}}));
 const result=await createReferenceDoiMatcher({http:client,delayMs:0})(identity,[{number:1,text:'H. Hänchen, Ann. Phys. (Berlin) 436, 333 (1947).',dois:[]}],[doi],createMockJobContext());assert.deepEqual(result.doiList,[doi]);
});
test('ACS年份前无逗号、No.文章号和Unicode减号页码可按书目匹配',()=>{
 assert.equal(compactReferenceMatches('Bliokh, K. Y.; Aiello, A. Beam shifts: an overview. J. Opt. 2013, 15, No. 014001.',{authors:['Bliokh'],journals:['Journal of Optics'],year:2013,volume:'15',articleNumber:'014001'}),true);
 assert.equal(compactReferenceMatches('Artmann, K. Ann. Phys. 1948, 437, 87−102.',{authors:['Artmann'],journals:['Annalen der Physik'],year:1948,volume:'437',firstPage:'87-102'}),true);
});
