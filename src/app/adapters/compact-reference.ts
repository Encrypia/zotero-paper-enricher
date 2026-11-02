export interface CompactCandidate {
 year:number|null;authors?:string[];journals?:string[];volume?:string|null;firstPage?:string|null;articleNumber?:string|null;
}
export interface CompactReference {prefix:string;volume:string;locator:string;year:number}
const words=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const ignored=new Set(['of','the','and','der','de','des']);
/** No-title physics (volume, page (year)), Vancouver and year-first compact records. */
export function parseCompactReference(text:string):CompactReference|null{
 const clean=text.replace(/−/g,'–').replace(/\s+/g,' ').trim().replace(/[.\s]+$/,'');
 const patterns=[
  /^(.*?)\s*(\d+[a-z]?)\s*(?:\(\d+[^)]*\))?\s*[,;:]\s*([a-z]?\d+[a-z]?)(?:\s*[-–—]\s*[a-z]?\d+[a-z]?)?\s*[,;]?\s*\(([12]\d{3})\)$/i,
  /^(.*?)\s*([12]\d{3})\s*;\s*(\d+[a-z]?)\s*(?:\(\d+[^)]*\))?\s*:\s*([a-z]?\d+[a-z]?)(?:\s*[-–—]\s*[a-z]?\d+[a-z]?)?$/i,
  /^(.*?)\s*(?:[,;]\s*|\s+)([12]\d{3})\s*[,;]\s*(\d+[a-z]?)\s*[,;:]\s*(?:No\.?\s*)?([a-z]?\d+[a-z]?)(?:\s*[-–—]\s*[a-z]?\d+[a-z]?)?$/i,
 ];
 for(const [index,pattern]of patterns.entries()){const m=pattern.exec(clean);if(m)return index===0?{prefix:m[1]!,volume:m[2]!.toLowerCase(),locator:m[3]!.toLowerCase(),year:Number(m[4])}:{prefix:m[1]!,volume:m[3]!.toLowerCase(),locator:m[4]!.toLowerCase(),year:Number(m[2])};}
 return null;
}
function abbreviation(short:string,long:string):boolean{
 if(short===long)return true;
 if(short==='j'&&long==='journal')return true;
 return short.length>=2&&long.startsWith(short);
}
/** Require all five bibliographic clues and the first author's family name; never use volume/year alone. */
export function compactReferenceMatches(text:string,candidate:CompactCandidate):boolean{
 const ref=parseCompactReference(text);if(!ref||ref.year!==candidate.year||!candidate.volume||ref.volume!==candidate.volume.trim().toLowerCase())return false;
 const locators=[candidate.firstPage?.split(/[-–—−]/)[0],candidate.articleNumber].filter((v):v is string=>!!v).map(v=>v.trim().toLowerCase());
 if(!locators.includes(ref.locator))return false;
 const first=candidate.authors?.[0];if(!first)return false;const family=words(first);if(!family.length||family.every(word=>word.length<2))return false;
 const prefix=words(ref.prefix.replace(/\([^)]*\)/g,' '));
 for(const journal of candidate.journals??[]){
  const full=words(journal).filter(word=>!ignored.has(word));if(!full.length)continue;
  // Journal words are the trailing words before volume. Keep author words separate.
  for(let start=Math.max(0,prefix.length-full.length-4);start<prefix.length;start++){
   const printed=prefix.slice(start).filter(word=>!ignored.has(word));if(printed.length!==full.length||!printed.every((word,i)=>abbreviation(word,full[i]!)))continue;
   const authorWords=prefix.slice(0,start);
   if(authorWords.some((_,i)=>family.every((word,j)=>authorWords[i+j]===word)))return true;
  }
 }
 return false;
}
