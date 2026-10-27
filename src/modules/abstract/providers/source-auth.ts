import type { HttpClient } from '../../../contracts/http.js';
import type { JobContext } from '../../../contracts/jobs.js';
import { ProviderRequestError, requestJson, type RetryPolicy } from '../http.js';

/** 凭据仅进入所属来源的请求头；不带Key时沿用匿名查询。 */
export async function requestSourceJson(http:HttpClient,url:string,provider:string,credential:string|null,ctx:JobContext,retry:RetryPolicy) {
  const headers:Record<string,string>={};
  if(credential) {
    if(provider==='openalex')headers.Authorization=`Bearer ${credential}`;
    else if(provider==='semantic_scholar')headers['x-api-key']=credential;
    else if(provider==='crossref')headers['Crossref-Plus-API-Token']=`Bearer ${credential}`;
  }
  try {return await requestJson(http,url,{provider,headers},ctx,retry);}
  catch(error) {
    if(credential&&error instanceof ProviderRequestError)throw new ProviderRequestError({...error.providerError,message:error.providerError.message.split(credential).join('[REDACTED]')});
    throw error;
  }
}
