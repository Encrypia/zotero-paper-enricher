import type { WorkIdentity } from '../../contracts/identity.js';
import { workKey } from './work-key.js';

/**
 * 共同被引（co-citation）与文献耦合（bibliographic coupling）是两个统计量，
 * 不是边的方向。两者输入集合不同，禁止互相替代：
 * - 文献耦合看「参考文献集合」的交集；
 * - 共同被引看「引用了本文献的文献集合」的交集。
 */
export function toWorkKeys(works: readonly WorkIdentity[]): string[] {
  const keys = new Set<string>();
  for (const work of works) {
    const key = workKey(work);
    if (key) keys.add(key);
  }
  return [...keys];
}

/** 文献耦合：两篇文献共享的参考文献数。 */
export function bibliographicCouplingCount(
  aReferences: readonly WorkIdentity[],
  bReferences: readonly WorkIdentity[],
): number {
  const bKeys = new Set(toWorkKeys(bReferences));
  return toWorkKeys(aReferences).filter((key) => bKeys.has(key)).length;
}

/**
 * 共同被引：同时引用两篇文献的文献数。
 * 输入必须是「谁引用了它」的集合，传入参考文献集合会得到错误结论。
 */
export function coCitationCount(
  aCitingWorks: readonly WorkIdentity[],
  bCitingWorks: readonly WorkIdentity[],
): number {
  const bKeys = new Set(toWorkKeys(bCitingWorks));
  return toWorkKeys(aCitingWorks).filter((key) => bKeys.has(key)).length;
}
