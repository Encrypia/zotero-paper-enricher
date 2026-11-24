export interface CstPublisher {id:string;label:string;prefixes:string[];hosts:string[];institutionNames:string[];pdfSelectors:string[]}
const names=['CSTCloud ID','CSTCloud','China Science and Technology Network','China/CAS Access Federation'];
export const CST_INSTITUTION_LABEL='中国科学院大学（CSTCloud）';
// 用户要求：能自动下载就自动下载。此前为规避反复验证把这些出版社整条停用，
// 现在改为全部尝试，失败时再走机构认证/人工兜底。
const disabledPdfPrefixes=new Set<string>();
export const AUTOMATIC_PDF_DISABLED_MESSAGE='此出版社已停用自动全文下载，请在浏览器中打开并用 Connector 保存 PDF';
export function automaticPdfDisabled(doi:string|null|undefined):boolean{
 const clean=(doi??'').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').replace(/^doi:\s*/i,'');
 return disabledPdfPrefixes.has(clean.toLowerCase().split('/')[0]!);
}
export function cstInstitutionScore(label:string,value=''):number{
 if(trustedCstIdp(value))return 5;
 const cst=/CST\s*Cloud|CSTNET|China Science and Technology Network|China\/CAS Access Federation|中国科技网|中国科技云|^CST$/i.test(label);
 if(cst&&/中国科学院大学|University of Chinese Academy of Sciences/i.test(label))return 6;
 if(cst)return 4;
 return /(?:@-member@|@)ucas\.ac\.cn/i.test(label+' '+value)?3:0;
}
export const CST_PUBLISHERS:CstPublisher[]=[
 {id:'elsevier',label:'Elsevier',prefixes:['10.1016'],hosts:['sciencedirect.com','linkinghub.elsevier.com','auth.elsevier.com','pdf.sciencedirectassets.com'],institutionNames:names,pdfSelectors:['a[href*="/pdfft"]','a[href*="sciencedirectassets.com"]']},
 {id:'springer',label:'Springer Nature',prefixes:['10.1007','10.1140','10.1038','10.1186'],hosts:['link.springer.com','link.springernature.com','nature.com','wayf.springernature.com','idp.springernature.com'],institutionNames:names,pdfSelectors:['a[href*="/content/pdf/"]','a[href$=".pdf"]']},
 {id:'wiley',label:'Wiley',prefixes:['10.1002','10.1111'],hosts:['onlinelibrary.wiley.com','wiley.com'],institutionNames:names,pdfSelectors:['a[href*="/doi/pdf/"]','a[href*="/doi/pdfdirect/"]']},
 {id:'acs',label:'ACS',prefixes:['10.1021'],hosts:['pubs.acs.org','acs.org'],institutionNames:names,pdfSelectors:['a[href*="/doi/pdf/"]']},
 {id:'ieee',label:'IEEE',prefixes:['10.1109'],hosts:['ieeexplore.ieee.org','ieee.org'],institutionNames:names,pdfSelectors:['iframe[src*="/ielx"]','a[href*="/stampPDF/"]','a[href*="/ielx"]']},
 {id:'aip',label:'AIP',prefixes:['10.1063'],hosts:['pubs.aip.org','aip.org','sso.aip.org'],institutionNames:names,pdfSelectors:['a[href*="/article-pdf/"]','a[href*="/doi/pdf/"]']},
 {id:'aps',label:'APS',prefixes:['10.1103'],hosts:['journals.aps.org','link.aps.org','aps.org'],institutionNames:names,pdfSelectors:['a[href*="/pdf/"]','a[href*="/doi/pdf/"]']},
 {id:'iop',label:'IOP',prefixes:['10.1088'],hosts:['iopscience.iop.org','iop.org'],institutionNames:names,pdfSelectors:['a[href$="/pdf"]']},
 {id:'optica',label:'Optica / OSA',prefixes:['10.1364'],hosts:['opg.optica.org','optica.org','auth.osa.org','osapublishing.org'],institutionNames:names,pdfSelectors:['a[href*="viewmedia.cfm"]','a[href*="directpdf.cfm"]']},
 {id:'spie',label:'SPIE',prefixes:['10.1117'],hosts:['spiedigitallibrary.org','spie.org'],institutionNames:names,pdfSelectors:['a[href*="/proceedings/Download"]','a[href*="/journals/Download"]','a[href$=".pdf"]']},
 {id:'rsc',label:'RSC',prefixes:['10.1039'],hosts:['pubs.rsc.org','rsc.org'],institutionNames:names,pdfSelectors:['a[href*="/content/articlepdf/"]']},
 {id:'science',label:'Science',prefixes:['10.1126'],hosts:['science.org'],institutionNames:names,pdfSelectors:['a[href*="/doi/pdf/"]']},
 {id:'taylor',label:'Taylor & Francis',prefixes:['10.1080'],hosts:['tandfonline.com'],institutionNames:names,pdfSelectors:['a[href*="/doi/pdf/"]']},
 {id:'degruyter',label:'De Gruyter',prefixes:['10.1515'],hosts:['degruyter.com','degruyterbrill.com'],institutionNames:names,pdfSelectors:['a[href$="/pdf"]']},
 {id:'pnas',label:'PNAS',prefixes:['10.1073'],hosts:['pnas.org'],institutionNames:names,pdfSelectors:['a[href*="/doi/pdf/"]']},
];
export function cstPublisher(doi:string):CstPublisher|null{return CST_PUBLISHERS.find(p=>p.prefixes.includes(doi.toLowerCase().split('/')[0]!))??null;}
export function matchesHost(host:string,allowed:readonly string[]):boolean{return allowed.some(h=>host===h||host.endsWith('.'+h));}
export const CST_IDP_ORIGINS=['https://passport.escience.cn'];
/** 认证证据可接受的域：CSTCloud 登录后常跳到 passport2 / 用户中心等子域。 */
const CST_AUTH_HOSTS=['escience.cn','cstcloud.net'];
export function trustedCstIdp(url:string):boolean{
 try{
  const u=new URL(url);
  if(CST_IDP_ORIGINS.includes(u.origin))return true;
  // 同一运营方的子域：passport2.escience.cn、uc.cstcloud.net 等。
  return u.protocol==='https:'&&CST_AUTH_HOSTS.some(host=>u.hostname===host||u.hostname.endsWith('.'+host));
 }catch{return false}
}
export function publisherUrlAllowed(url:string,publisher:CstPublisher):boolean{try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password&&matchesHost(u.hostname,publisher.hosts)}catch{return false}}
export function signedPdfExpired(url:string,now=Date.now()):boolean{
 try{const q=new URL(url).searchParams,raw=q.get('X-Amz-Date'),seconds=Number(q.get('X-Amz-Expires'));if(!raw||!seconds)return false;const m=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(raw);if(!m)return true;return now+5000>=Date.UTC(+m[1]!,+m[2]!-1,+m[3]!,+m[4]!,+m[5]!,+m[6]!)+seconds*1000;}catch{return true}
}

/** 每个出版商一个样本 DOI，仅用于探测内置浏览器能否通过 Cloudflare。 */
export const CST_PUBLISHER_SAMPLES:{publisherId:string;label:string;doi:string}[]=[
 {publisherId:'elsevier',label:'Elsevier',doi:'10.1016/j.bios.2022.114084'},
 {publisherId:'springer',label:'Springer Nature',doi:'10.1038/s41467-022-34196-7'},
 {publisherId:'wiley',label:'Wiley',doi:'10.1002/anie.201908806'},
 {publisherId:'acs',label:'ACS',doi:'10.1021/acs.analchem.0c04377'},
 {publisherId:'ieee',label:'IEEE',doi:'10.1109/TNNLS.2020.2978756'},
 {publisherId:'aip',label:'AIP',doi:'10.1063/5.0345482'},
 {publisherId:'optica',label:'Optica',doi:'10.1364/OE.439869'},
 {publisherId:'spie',label:'SPIE',doi:'10.1117/1.3497564'},
 {publisherId:'science',label:'Science',doi:'10.1126/science.1186476'},
 {publisherId:'taylor',label:'Taylor & Francis',doi:'10.1080/05704928.2023.2270035'},
 {publisherId:'degruyter',label:'De Gruyter',doi:'10.1515/nanoph-2017-0022'},
 {publisherId:'pnas',label:'PNAS',doi:'10.1073/pnas.1804548115'},
];

/**
 * 已知出版社的直链 PDF 地址。
 *
 * 为什么需要：doi.org 落到的是文章页（HTML 阅读器），Connector 只能保存网页快照；
 * 直达 PDF 的 URL 才能让 Connector 存成 PDF 附件。
 * 未覆盖的出版社返回 null，调用方回落到 doi.org。
 */
export function pdfUrlForDoi(doi:string,itemUrl?:string):string|null{
 const clean=(doi??'').trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//,'').replace(/^doi:\s*/,'');
 if(!clean)return null;
 if(clean.startsWith('10.1002/')||clean.startsWith('10.1111/'))return `https://onlinelibrary.wiley.com/doi/pdf/${clean}`;
 if(clean.startsWith('10.1007/')||clean.startsWith('10.1038/')||clean.startsWith('10.1140/')||clean.startsWith('10.1186/'))return `https://link.springer.com/content/pdf/${clean}.pdf`;
 if(clean.startsWith('10.1021/'))return `https://pubs.acs.org/doi/pdf/${clean}`;
 if(clean.startsWith('10.1126/'))return `https://www.science.org/doi/pdf/${clean}`;
 if(clean.startsWith('10.1080/'))return `https://www.tandfonline.com/doi/pdf/${clean}`;
 if(clean.startsWith('10.1073/'))return `https://www.pnas.org/doi/pdf/${clean}`;
 if(clean.startsWith('10.1515/'))return `https://www.degruyter.com/document/doi/${clean}/pdf`;
 // Elsevier：PII 只存在于文章页 URL 中，用它拼 pdfft 下载链接。
 if(clean.startsWith('10.1016/')){
  const pii=/\/pii\/([A-Za-z0-9]+)/.exec(itemUrl??'');
  if(pii)return `https://www.sciencedirect.com/science/article/pii/${pii[1]}/pdfft?isDTMRedir=true&download=true`;
  return null;
 }
 return null;
}
