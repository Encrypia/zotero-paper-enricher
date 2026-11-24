import type {PrefAccess} from './prefs.js';
export interface CstCipher {encryptString(value:string):string;decryptString(value:string):string}
const KEY='credentials.cstcloud.encrypted';
export function createCstVault(prefs:PrefAccess,cipher:()=>CstCipher|null){
 const read=():{account:string;password:string;autoLogin:boolean}|null=>{const raw=prefs.get(KEY);if(typeof raw!=='string'||!raw)return null;const backend=cipher();if(!backend)throw Error('本机加密服务不可用');const value=JSON.parse(backend.decryptString(raw));if(typeof value.account!=='string'||typeof value.password!=='string')throw Error('机构凭据不可用');return{account:value.account,password:value.password,autoLogin:value.autoLogin===true};};
 return{
  status(){try{const available=!!cipher(),saved=typeof prefs.get(KEY)==='string'&&!!prefs.get(KEY);const value=saved&&available?read():null;return{available,saved,accountHint:value?value.account.slice(0,2)+'***@'+(value.account.split('@')[1]??''): '',account:value?.account??'',autoLogin:value?.autoLogin??false};}catch{return{available:false,saved:!!prefs.get(KEY),accountHint:'',account:'',autoLogin:false}}},
  save(account:string,password:string,_autoLogin:boolean){const backend=cipher();if(!backend)throw Error('本机加密服务不可用，未保存密码');if(!account.trim()||!password)throw Error('请输入机构邮箱和密码');prefs.set(KEY,backend.encryptString(JSON.stringify({account:account.trim(),password,autoLogin:true})));},
  clear(){prefs.set(KEY,'');},
  read,
 };
}
