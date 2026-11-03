export type InstitutionProvider = 'none'|'cstcloud'|'carsi'|'proxy';
export interface InstitutionConfig {provider:InstitutionProvider;openDoi:boolean;loginUrl:string;proxyTemplate:string}
export interface InstitutionAccess {
 read():InstitutionConfig;
 write(config:InstitutionConfig):void;
 openLogin():void;
 findSelected():Promise<string>;
 stop():void;
}
