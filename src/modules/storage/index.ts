/**
 * 02-storage 对外入口。
 *
 * 其他模块只应通过 `ServiceMap` 的 `identity` / `storage` 使用本模块；
 * 这里额外导出工厂与本地工具，供 12 在 app 组装时注入真实 reader/writer/backend。
 */

export * from './backend.js';
export * from './citation-cache.js';
export * from './doi.js';
export * from './guards.js';
export * from './identity.js';
export * from './issn.js';
export * from './jobs.js';
export * from './migrations.js';
export * from './service.js';
export * from './zotero.js';
