/**
 * 补全窗口可用的只读/可清缓存接口（由 app 层注入，UI 不直接碰 prefs）。
 */
export interface DoiNegativeCacheLike {
  /** 该 DOI 是否仍在「全来源无记录」负缓存有效期内。 */
  read(doi: string): boolean;
  /** 记录一次全来源无记录。 */
  write(doi: string, reason: string): void;
  /** 清除全部缓存，返回清除条数。 */
  clearAll(): number;
  /** 当前有效条目数。 */
  size(): number;
}
