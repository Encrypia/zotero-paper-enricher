export const SOURCE_CREDENTIAL_FIELDS = [
  {id:'openalex',label:'OpenAlex API Key',signupUrl:'https://openalex.org/settings/api-key'},
  {id:'semantic_scholar',label:'Semantic Scholar API Key',signupUrl:'https://www.semanticscholar.org/product/api#api-key-form'},
  {id:'crossref',label:'Crossref Plus Token',signupUrl:'https://www.crossref.org/services/metadata-retrieval/metadata-plus/#how-metadata-plus-works'},
] as const;

export interface SourceCredentialAccess {
  masked(providerId:string):Promise<string|null>;
  save(providerId:string,secret:string):Promise<unknown>;
  clear(providerId:string):Promise<void>;
  validate(providerId:string):Promise<SourceKeyValidation>;
}

export interface SourceKeyValidation {
  status:'valid'|'invalid'|'unavailable';
  message:string;
}
