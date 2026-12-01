import type {CollectionRef,ItemRef} from '../contracts/identity.js';
import type {LifecyclePhase} from '../contracts/state.js';

/**
 * 机构下载相位（v1.7.0）：统一采用 contracts/state.ts 的生命周期词汇。
 *
 * 旧值对应关系：`scanning` → `running`（“读取收藏夹”由 message 说明）、
 * `completed` → `done`；`idle`/`running`/`paused`/`stopped` 保持不变。
 * `as const satisfies` 保证这里的每个值都属于 canonical 相位。
 */
export const CST_PHASES = ['idle', 'running', 'paused', 'stopped', 'done'] as const satisfies readonly LifecyclePhase[];
export type CstPhase = (typeof CST_PHASES)[number];
export interface CstProgress {phase:CstPhase;total:number;completed:number;saved:number;existing:number;failed:number;pending:number;currentLabel:string;provider:string;message:string}
export interface CstAccess {
 authenticationStatus?():{verified:boolean;checkedAt:number|null;message:string};
 ensureFulltext(item:ItemRef,signal:AbortSignal,position:{number:number;total:number},jobId:string):Promise<{ok:boolean;added:boolean;message:string}>;
 testAuthentication(onProgress?:(text:string)=>void):Promise<string>;
 probeBrowser(url?:string):Promise<{ok:boolean;message:string}>;
 probePublishers(onProgress?:(text:string)=>void):Promise<{blocked:string[];message:string}>;
 publisherProbe():{at:string;blocked:string[];message:string}|null;
 savePublisherProbe(state:{at:string;blocked:string[];message:string}):void;
 cancelAuthenticationTest():void;
 status():CstProgress;
 subscribe(listener:(state:CstProgress)=>void):()=>void;
 credentialStatus():{available:boolean;saved:boolean;accountHint:string;account:string;autoLogin:boolean};
 saveCredential(account:string,password:string,autoLogin:boolean):void;
 savedCredential():{account:string;password:string}|null;
 verifyState():{hash:string;result:'success'|'failure';at:string}|null;
 saveVerifyState(state:{hash:string;result:'success'|'failure';at:string}):void;
 /** 浏览器下载 PDF 检测：开关与目录（设置页展示，查找全文使用）。 */
 downloadState():{enabled:boolean;dir:string};
 setDownloadEnabled(enabled:boolean):void;
 /** 重新探测浏览器下载目录并保存；返回探测到的目录与失败原因。 */
 refreshDownloadDir():Promise<{dir:string;error:string}>;
 /** 手动设置下载目录（空串表示清除）。 */
 setDownloadDir(dir:string):void;
 clearCredential():void;
 startSelected():Promise<void>;
 startCurrentCollection():Promise<void>;
 startCollection(collection:CollectionRef):Promise<void>;
 startItems(items:ItemRef[]):Promise<void>;
 resume():Promise<void>;
 stop():void;
 openVerification():void;
 dispose():void;
}
