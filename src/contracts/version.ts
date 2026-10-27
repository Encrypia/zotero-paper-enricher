/**
 * 公共契约版本。
 *
 * 冻结后由基础任务集中修订：任何字段语义、可空性或错误语义的变化都必须提升版本，
 * 并同步更新 src/contracts/README.md。业务模块不得直接修改本文件。
 */
export const CONTRACTS_VERSION = '1.3.6';

/**
 * provenance.schemaVersion 使用的默认值。
 * 各模块若需独立版本（例如存储迁移版本），必须在该记录自己的字段中单独声明。
 */
export const SCHEMA_VERSION = CONTRACTS_VERSION;

/** 契约版本是否与当前运行时兼容；只比较主版本号。 */
export function isCompatibleSchemaVersion(version: string | null): boolean {
  if (!version) return false;
  const major = (value: string): string => value.split('.')[0] ?? '';
  return major(version) === major(CONTRACTS_VERSION);
}
