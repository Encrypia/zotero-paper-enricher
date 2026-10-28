import {pageLines,parseReferenceLayout} from '../reference-layout.js';
const host=globalThis as unknown as {onmessage:(event:{data:{id:number;method:string;args:unknown[]}})=>void;postMessage:(value:unknown)=>void};
host.onmessage=({data})=>{try{const value=data.method==='page'?pageLines(data.args[0] as Parameters<typeof pageLines>[0],data.args[1] as number):parseReferenceLayout(data.args[0] as Parameters<typeof parseReferenceLayout>[0]);host.postMessage({id:data.id,value});}catch(error){host.postMessage({id:data.id,error:String(error)});}};
