export type InstitutionProvider = 'none'|'cstcloud'|'carsi'|'proxy';
export interface InstitutionConfig {provider:InstitutionProvider;openDoi:boolean;loginUrl:string;proxyTemplate:string}
export interface InstitutionAccess {
 cst?:import('./cst-access.js').CstAccess;
 read():InstitutionConfig;
 write(config:InstitutionConfig):void;
 openLogin():void;
 findSelected():Promise<string>;
 stop():void;
}
