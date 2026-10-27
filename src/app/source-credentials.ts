import type { CredentialStore } from './adapters/credentials.js';
import type { SettingsStore } from '../contracts/settings.js';
import { buildDefaultModuleSettings } from '../ui/settings-state.js';
import { SOURCE_CREDENTIAL_FIELDS, type SourceCredentialAccess } from '../ui/source-credentials.js';
import { maskApiKey } from './ai-credential.js';
import type { HttpClient } from '../contracts/http.js';
import { validateSourceKey } from './source-key-validation.js';

export function sourceCredentialId(providerId:string):string {
  if(!SOURCE_CREDENTIAL_FIELDS.some(field=>field.id===providerId))throw Error('不支持的抓取来源');
  return `pe-source.${providerId}`;
}

function usesSourceCredential(moduleId:string,field:string,providerId:string):boolean {
  if(!SOURCE_CREDENTIAL_FIELDS.some(source=>source.id===providerId))return false;
  return moduleId==='citations'||(moduleId==='abstract'&&field==='abstract')||((moduleId==='abstract'||moduleId==='affiliation')&&field==='affiliation'&&(providerId==='openalex'||providerId==='crossref'));
}

export function createSourceCredentialManager(store:CredentialStore,settings:SettingsStore,http?:HttpClient):SourceCredentialAccess & {activeRef(providerId:string,configuredRef:string|null):Promise<string|null>} {
  const activeRef=async(providerId:string,configuredRef:string|null)=>{
    const fixed=sourceCredentialId(providerId);
    if(await store.resolve(fixed))return fixed;
    if(configuredRef?.startsWith('pe-ai.')||(configuredRef?.startsWith('pe-source.')&&configuredRef!==fixed))return null;
    return configuredRef;
  };
  return {
    activeRef,
    async masked(providerId){
      const config=await settings.readModule('citations');
      const legacy=config?.fields.find(f=>f.field==='citations')?.providers.find(p=>p.id===providerId)?.credentialRef??null;
      const ref=await activeRef(providerId,legacy);
      const secret=ref?await store.resolve(ref):null;
      return secret?maskApiKey(secret):null;
    },
    async save(providerId,secret){
      const id=sourceCredentialId(providerId);const value=secret.trim();
      if(!value)throw Error('请输入 API Key');
      await store.store(id,value);
      return id;
    },
    async validate(providerId){
      const config=await settings.readModule('citations');
      const legacy=config?.fields.find(f=>f.field==='citations')?.providers.find(p=>p.id===providerId)?.credentialRef??null;
      const ref=await activeRef(providerId,legacy);
      const secret=ref?await store.resolve(ref):null;
      if(!secret)return {status:'invalid',message:'尚未保存 API Key'};
      if(!http)return {status:'unavailable',message:'已保存；当前环境无法验证'};
      return validateSourceKey(http,providerId,secret);
    },
    async clear(providerId){
      await store.remove(sourceCredentialId(providerId));
      for(const moduleId of ['citations','abstract','affiliation']) {
        const config=await settings.readModule(moduleId);
        if(config)await settings.writeModule({...config,fields:config.fields.map(field=>({...field,providers:field.providers.map(provider=>provider.id===providerId&&usesSourceCredential(moduleId,field.field,provider.id)?{...provider,credentialRef:null}:provider)}))});
      }
    },
  };
}

/** 运行时注入凭据引用；普通偏好不保存 Key，恢复默认也不会丢失已保存凭据。 */
export function withSourceCredentials(settings:SettingsStore,manager:ReturnType<typeof createSourceCredentialManager>):SettingsStore {
  return {
    ...settings,
    async readModule(id){
      if(id!=='citations'&&id!=='abstract'&&id!=='affiliation')return settings.readModule(id);
      const saved=await settings.readModule(id);
      const defaults=buildDefaultModuleSettings(id,new Date().toISOString());
      // 机构服务兼容旧abstract字段，同时优先读取UI独立保存的affiliation模块。
      const affiliationDefaults=id==='abstract'?buildDefaultModuleSettings('affiliation',defaults.updatedAt).fields[0]:null;
      if(affiliationDefaults)defaults.fields.push(affiliationDefaults);
      const config=saved?{...saved,fields:[...saved.fields,...defaults.fields.filter(f=>!saved.fields.some(old=>old.field===f.field))]}:{...defaults,fields:[...defaults.fields]};
      if(id==='abstract') {
        const dedicated=(await settings.readModule('affiliation'))?.fields.find(f=>f.field==='affiliation');
        if(dedicated)config.fields=config.fields.map(field=>field.field==='affiliation'?dedicated:field);
      }
      return {...config,fields:await Promise.all(config.fields.map(async field=>{
        if(id==='abstract'&&field.field!=='abstract'&&field.field!=='affiliation')return field;
        // 空来源列表原本代表使用默认来源，注入后仍维持此行为。
        const providers=field.providers.length?field.providers:defaults.fields.find(f=>f.field===field.field)?.providers??[];
        return {...field,providers:await Promise.all(providers.map(async provider=>usesSourceCredential(id,field.field,provider.id)?{...provider,credentialRef:await manager.activeRef(provider.id,provider.credentialRef)}:provider))};
      }))};
    },
  };
}
