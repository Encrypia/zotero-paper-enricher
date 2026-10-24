/**
 * 随机标识与内容哈希。
 *
 * 运行环境同时包含 Zotero（Gecko）与 Node 测试：不导入 `node:crypto`，
 * 只使用运行时普遍提供的 WebCrypto，并在不可用时退化为确定性伪随机实现
 * （仅用于本地标识，配对失败退化的风险在 HANDOFF 中说明）。
 */

const SECRET_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

interface CryptoLike {
  getRandomValues?: (array: Uint8Array) => Uint8Array;
  subtle?: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> };
}

function cryptoLike(): CryptoLike | null {
  const candidate = (globalThis as { crypto?: CryptoLike }).crypto;
  return candidate ?? null;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const source = cryptoLike();
  if (source?.getRandomValues) {
    source.getRandomValues(bytes);
    return bytes;
  }
  for (let index = 0; index < length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256) & 0xff;
  }
  return bytes;
}

function encode(bytes: Uint8Array, alphabet: string): string {
  let result = '';
  for (const byte of bytes) result += alphabet[byte % alphabet.length] ?? '0';
  return result;
}

/** 密钥样式的随机串（62 字符表）。 */
export function randomSecret(length = 32): string {
  return encode(randomBytes(length), SECRET_ALPHABET);
}

/** 标识样式的随机串（大写 + 数字，便于抄写）。 */
export function randomId(length = 12): string {
  return encode(randomBytes(length), CODE_ALPHABET);
}

/** 配对码：8 位、分成两段，便于用户输入。 */
export function createPairingCodeValue(): string {
  return `${randomId(4)}-${randomId(4)}`;
}

/** 去掉分隔符并统一大写；用于比较用户输入与已签发配对码。 */
export function normalizePairingCode(code: string): string {
  return code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function fnv1a64Hex(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * 文本内容哈希（SHA-256 十六进制）。
 *
 * 审计只保存哈希用于"写前/写后是否变化"比对，绝不保存正文。
 * 无 WebCrypto 时退化为 FNV-1a：确定性可用，但不是密码学哈希，HANDOFF 已说明。
 */
export async function hashText(text: string): Promise<string> {
  const subtle = cryptoLike()?.subtle;
  const bytes = new TextEncoder().encode(text);
  if (subtle) {
    const digest = await subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }
  return fnv1a64Hex(text);
}

/** 稳定键：libraryId/itemKey。 */
export function itemKeyOf(item: { libraryId: number; itemKey: string }): string {
  return `${item.libraryId}/${item.itemKey}`;
}
