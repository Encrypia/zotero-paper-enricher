import type { HttpClient } from '../contracts/http.js';
import type { SourceKeyValidation } from '../ui/source-credentials.js';

/** 仅发送轻量验证请求；不降级为匿名请求，不返回服务端原文或密钥。 */
export async function validateSourceKey(http:HttpClient,providerId:string,secret:string):Promise<SourceKeyValidation> {
  const configs:Record<string,{url:string;headers:Record<string,string>}>= {
    openalex:{url:'https://api.openalex.org/rate-limit',headers:{Authorization:`Bearer ${secret}`}},
    semantic_scholar:{url:'https://api.semanticscholar.org/graph/v1/paper/DOI:10.1038/nature12373?fields=paperId',headers:{'x-api-key':secret}},
    crossref:{url:'https://api.crossref.org/works?rows=0',headers:{'Crossref-Plus-API-Token':`Bearer ${secret}`}},
  };
  const config=configs[providerId];
  if(!config)return {status:'unavailable',message:'不支持的抓取来源'};
  try {
    const response=await http.request(config.url,{headers:{Accept:'application/json',...config.headers},timeoutMs:12000,maxBytes:65536});
    let body:Record<string,unknown>|null=null;
    try {const parsed:unknown=JSON.parse(response.body);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))body=parsed as Record<string,unknown>;}catch{/* HTML 拦截页不作为认证结果。 */}
    const authText=body?JSON.stringify([body.error,body.code,body.message]):'';
    if(response.status===401||(response.status===403&&/invalid.{0,20}(key|token)|(?:key|token).{0,20}(invalid|not.activated)|unauthorized/i.test(authText))){
      return {status:'invalid',message:/not.activated/i.test(authText)?'Key 尚未激活，请先完成邮箱验证':'Key 无效或无访问权限'};
    }
    if(response.status===429)return {status:'unavailable',message:'已保存；站点限流或额度不足，暂时无法验证，请稍后按回车重试'};
    if(response.status!==200||!body||body.error)return {status:'unavailable',message:'已保存；站点暂时无法验证，请稍后按回车重试'};
    if(providerId==='crossref') {
      const pool=Object.entries(response.headers).find(([name])=>name.toLowerCase()==='x-api-pool')?.[1];
      if(pool?.toLowerCase()!=='plus')return {status:'unavailable',message:'已保存；未确认 Metadata Plus 认证，暂不能判定 Key 有效'};
    } else if(providerId==='semantic_scholar'&&typeof body.paperId!=='string') {
      return {status:'unavailable',message:'已保存；验证响应异常，请稍后按回车重试'};
    } else if(providerId==='openalex'&&!Object.keys(body).length) {
      return {status:'unavailable',message:'已保存；验证响应异常，请稍后按回车重试'};
    }
    return {status:'valid',message:'已保存，Key 验证通过'};
  } catch {
    return {status:'unavailable',message:'已保存；网络异常或超时，暂时无法验证，请稍后按回车重试'};
  }
}
