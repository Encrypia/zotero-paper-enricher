import type {CollectionRef,ItemRef} from '../contracts/identity.js';
export type CstPhase='idle'|'scanning'|'running'|'paused'|'stopped'|'completed';
export interface CstProgress {phase:CstPhase;total:number;completed:number;saved:number;existing:number;failed:number;pending:number;currentLabel:string;provider:string;message:string}
export interface CstAccess {
 authenticationStatus?():{verified:boolean;checkedAt:number|null;message:string};
 ensureFulltext(item:ItemRef,signal:AbortSignal,position:{number:number;total:number},jobId:string):Promise<{ok:boolean;added:boolean;message:string}>;
 testAuthentication():Promise<string>;
 cancelAuthenticationTest():void;
 status():CstProgress;
 subscribe(listener:(state:CstProgress)=>void):()=>void;
 credentialStatus():{available:boolean;saved:boolean;accountHint:string;autoLogin:boolean};
 saveCredential(account:string,password:string,autoLogin:boolean):void;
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
