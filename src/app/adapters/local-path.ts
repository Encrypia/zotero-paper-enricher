/**
 * 本机路径处理。
 *
 * Gecko 在 Windows 上不接受混合分隔符：`E:\Zotero/paper-enricher/x.json`
 * 会抛 `NS_ERROR_FILE_UNRECOGNIZED_PATH`。契约层用 `/` 拼路径是合理的（跨平台），
 * 但真正触盘前必须归一化成本机分隔符——发现文件、凭据文件、记录存储都踩过这个坑。
 */

/** Windows 盘符或 UNC 开头的路径视为 Windows 路径。 */
export function isWindowsPath(filePath: string): boolean {
  return /^[A-Za-z]:/.test(filePath) || filePath.startsWith('\\\\');
}

/** 把 Windows 路径里的 `/` 统一成 `\`；其它平台的路径原样返回。 */
export function normalizeLocalPath(filePath: string): string {
  return isWindowsPath(filePath) ? filePath.replace(/\//g, '\\') : filePath;
}

/**
 * 拼接目录与文件名，分隔符跟随目录本身的风格。
 * 传入 `E:\Zotero` 得到 `E:\Zotero\name`，传入 `/home/x` 得到 `/home/x/name`。
 */
export function joinLocalPath(directory: string, name: string): string {
  const trimmed = directory.replace(/[\\/]+$/, '');
  const separator = isWindowsPath(trimmed) ? '\\' : '/';
  const cleanName = name.replace(/^[\\/]+/, '');
  return normalizeLocalPath(`${trimmed}${separator}${cleanName}`);
}
