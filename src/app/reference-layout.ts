export interface PdfChar {c:string;rect:number[];fontSize:number;spaceAfter?:boolean;lineBreakAfter?:boolean;paragraphBreakAfter?:boolean;hyphenated?:boolean}
export interface PdfPageData {viewBox:number[];chars:PdfChar[]}
export interface PdfLine {text:string;left:number;right:number;top:number;bottom:number;height:number;page:number;width:number}
export interface PdfReference {number:number;text:string;dois:string[]}
export interface ReferenceLayout {references:PdfReference[];complete:boolean;pagesRead:number;note:string;identityMatched?:boolean;identityNote?:string;documentTitle?:string}
const referenceHeadings=new Set(['references','referencesandnotes','referencesandlinks','referencescited','bibliography','literaturecited','literatur','literaturverzeichnis','bibliographie','参考文献']);
export const referenceHeading=(text:string)=>referenceHeadings.has(normalizeReferenceText(text.normalize('NFKC').trim().replace(/^[\d.]+\s*/,'')));
export function pageLines(data:PdfPageData,page:number):PdfLine[]{
 const lines:PdfLine[]=[];let chars:PdfChar[]=[];
 const flush=()=>{if(!chars.length)return;const text=chars.map(c=>c.c+(c.spaceAfter?' ':'')).join('').trim();if(text)lines.push({text,left:Math.min(...chars.map(c=>c.rect[0]!)),right:Math.max(...chars.map(c=>c.rect[2]!)),top:Math.max(...chars.map(c=>c.rect[3]!)),bottom:Math.min(...chars.map(c=>c.rect[1]!)),height:chars.reduce((s,c)=>s+c.fontSize,0)/chars.length,page,width:data.viewBox[2]!-data.viewBox[0]!});chars=[];};
 for(const char of data.chars){if(!char.rect||char.rect.length<4)continue;const last=chars.at(-1);if(last&&(Math.abs(char.rect[1]!-last.rect[1]!)>Math.max(char.fontSize,last.fontSize)*0.65 || char.rect[0]!-last.rect[2]!>Math.max(char.fontSize,last.fontSize)*4))flush();chars.push(char);if(char.lineBreakAfter||char.paragraphBreakAfter)flush();}flush();return lines;
}
export function normalizeReferenceText(text:string):string{return text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')}
export function referenceDois(text:string):string[]{return [...new Set((text.match(/10\.\d{4,9}\/[^\s<>"\]]+/gi)??[]).map(s=>s.replace(/[.,;，。)]+$/g,'').toLowerCase()))]}
/** Independently implemented layout rules: columns, repeated page edges and explicit numbering. */
export function parseReferenceLayout(pages:PdfLine[][]):ReferenceLayout{
 const all=pages.flat(),signature=(l:PdfLine)=>normalizeReferenceText(l.text.replace(/\d+/g,''));
 const ordered:PdfLine[]=[];
 for(const page of [...pages].sort((a,b)=>(a[0]?.page??0)-(b[0]?.page??0))){
  const lines=page.filter(l=>!all.some(other=>other.page!==l.page&&Math.abs(other.top-l.top)<2&&Math.abs(other.left-l.left)<3&&signature(l).length>0&&signature(other)===signature(l)));
  if(!lines.length)continue;const width=lines[0]!.width,mid=width/2;
  const left=lines.filter(l=>l.left<mid&&l.right<mid+width*.08),right=lines.filter(l=>l.left>mid-width*.08);
  const two=left.length>=3&&right.length>=3;
  if(two){const wide=lines.filter(l=>!left.includes(l)&&!right.includes(l));ordered.push(...[...left,...wide].sort((a,b)=>b.top-a.top||a.left-b.left),...right.sort((a,b)=>b.top-a.top||a.left-b.left));}
  else ordered.push(...lines.sort((a,b)=>b.top-a.top||a.left-b.left));
 }
 let heading=-1;for(let i=0;i<ordered.length;i++)if(referenceHeading(ordered[i]!.text))heading=i;
 const blocks=new Map<number,string>();let current=0,last=0,conflict=false,started=false;
 const section=ordered.slice(heading+1);
 for(const [index,line]of section.entries()){
  if(started&&/^(?:acknowledg(?:e)?ments?|appendix|author biographies|author contributions|competing interests|additional information|supporting information)\b/i.test(line.text.trim()))break;
  if(started&&/^(?:\d+(?:\.\d+)*\.?\s+)?(?:introduction|background|methods?|theory|results?(?: and discussion)?|discussion|conclusions?)\s*$/i.test(line.text.trim()))break;
  const parts=line.text.normalize('NFKC').split(/(?=\[\d{1,4}\])/g);
  for(const part of parts){const m=/^\s*(?:\[(\d{1,4})\]|\((\d{1,4})\)|(\d{1,4})[.)](?=\s|\p{Lu}|$)|(\d{1,4})(?=\s|\p{Lu}|$))\s*(.*)$/u.exec(part);
   if(m){const n=Number(m[1]??m[2]??m[3]??m[4]);if(n<1||n>10000)continue;if(current&&(!(m[5]??'').trim()||(n>=1800&&n<=2100)||(m[4]&&(n!==last+1||!/^\p{L}/u.test(m[5]??'')))||(n>last+1&&n>300))){blocks.set(current,(blocks.get(current)??'')+' '+part.trim());continue;}if(!started&&(n!==1||!(m[5]??'').trim()||/^[,;:.]/.test((m[5]??'').trim())))continue;
    if(!started&&heading<0){const text=m[5]??'',context=section.slice(index,index+4).map(value=>value.text).join(' ');const author=/^(?:\p{Lu}\.\s*){1,4}\p{Lu}[\p{L}'’−-]+|^\p{Lu}[\p{L}'’-]+\s*,?\s+\p{Lu}\.?[\s,;]/u.test(text);if(!author||!(/\b[12]\d{3}\b/.test(context)||referenceDois(context).length))continue;}
    if(n<=last){conflict=true;continue;}current=n;last=n;started=true;blocks.set(n,m[5]??'');}
   else if(current)blocks.set(current,(blocks.get(current)??'').replace(/-$/,'')+' '+part.trim());
  }
 }
 const references=[...blocks].map(([number,text])=>({number,text:text.trim(),dois:referenceDois(text)}));
 const complete=references.length>0&&!conflict&&references.length===last&&references[0]!.number===1;
 return {references,complete,pagesRead:pages.length,note:complete?'版式与编号连续':all.length===0?'PDF 没有可读取文字层，需先进行 OCR':heading<0&&!references.length?'未识别到参考文献区或带编号的书目':!references.length?'参考文献区未识别到显式编号，可能为作者—年份格式，可手动排序':'参考文献编号不连续或版式未能确认'};
}
