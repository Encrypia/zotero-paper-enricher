export type InstitutionProvider = 'none'|'cstcloud'|'carsi'|'proxy';
export interface InstitutionConfig {provider:InstitutionProvider;openDoi:boolean;loginUrl:string;proxyTemplate:string}
export interface InstitutionAccess {
 ensureFulltext?(item:import('../contracts/identity.js').ItemRef,ctx:import('../contracts/jobs.js').JobContext,position:{number:number;total:number}):Promise<{ok:boolean;added:boolean;message:string;pending?:boolean;externalUrl?:string}>;
 importLocalPdf?(item:import('../contracts/identity.js').ItemRef,signal:AbortSignal):Promise<{ok:boolean;message:string}>;
 openFulltext?(item:import('../contracts/identity.js').ItemRef,position:{number:number;total:number}):Promise<void>;
 subscribeFulltext?(listener:(event:{item:import('../contracts/identity.js').ItemRef;message:string})=>void):()=>void;
 cst?:import('./cst-access.js').CstAccess;
 read():InstitutionConfig;
 write(config:InstitutionConfig):void;
 openLogin():void;
 findSelected():Promise<string>;
 stop():void;
 /** 「查找全文」同时打开的外部浏览器数量（1–10，默认 3）。 */
 externalConcurrency?():number;
 setExternalConcurrency?(value:number):void;
 downloadState?(): { enabled: boolean; dir: string };
 setDownloadEnabled?(enabled: boolean): void;
 setDownloadDir?(dir: string): void;
 refreshDownloadDir?(): Promise<{ dir: string; error?: string }>;
}
