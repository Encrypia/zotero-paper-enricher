import type { RuntimeMainWindow, RuntimeZotero } from '../runtime.js';

/**
 * 配对确认窗口（模态）。
 *
 * 为什么不用 `Services.prompt.confirmEx`：在 Zotero 10 上实测弹出的是
 * 一个没有文案、只有 ok/cancel 的空框（按钮标志与父窗口都正确也不可控），
 * 既不显示请求方信息，也无法放"以后自动同意"勾选框。
 * 因此改用插件自己的 XHTML 窗口：样式与其它窗口一致，结果通过
 * `window.arguments[0].result` 回传。
 */

export interface PairingDialogRequest {
  clientName: string | null;
  remoteAddress: string | null;
  permissions: readonly string[];
}

export interface PairingDialogArgs extends PairingDialogRequest {
  result?: { confirmed: boolean; autoApprove: boolean } | null;
}

export interface PairingDialogResult {
  confirmed: boolean;
  autoApprove: boolean;
}

const DIALOG_URL = 'chrome://paper-enricher/content/pairing.xhtml';
const DIALOG_NAME = 'pe-pairing';
/**
 * 尺寸按内容收紧：固定 420 高会留一大片空白。
 * 560×330 刚好容纳标题 + 说明 + 三行信息 + 勾选框 + 按钮行。
 */
const FEATURES = 'chrome,modal,centerscreen,resizable=no,width=560,height=330';

export type PairingDialog = (request: PairingDialogRequest) => PairingDialogResult;

/**
 * 打开模态配对窗口并等待用户选择。
 *
 * `openDialog` 在模态时是同步的：窗口关闭后才返回，正好对上"请求要等用户答复"。
 * 任何异常（没有 openDialog、窗口加载失败）都按"未同意"处理，绝不放行。
 */
export function createPairingDialog(options: {
  zotero: RuntimeZotero;
  logger?: { warn(message: string, data?: Record<string, unknown>): void };
}): PairingDialog {
  return (request) => {
    const denied: PairingDialogResult = { confirmed: false, autoApprove: false };
    const win = options.zotero.getMainWindow?.() as (RuntimeMainWindow & {
      openDialog?: (url: string, name: string, features: string, ...args: unknown[]) => unknown;
    }) | null;
    if (!win?.openDialog) {
      options.logger?.warn('主窗口不支持 openDialog，无法显示配对确认');
      return denied;
    }
    const args: PairingDialogArgs = {
      clientName: request.clientName,
      remoteAddress: request.remoteAddress,
      permissions: [...request.permissions],
      result: null,
    };
    try {
      win.openDialog(DIALOG_URL, DIALOG_NAME, FEATURES, args);
    } catch (error) {
      options.logger?.warn('配对确认窗口打开失败', {
        error: error instanceof Error ? error.message : String(error),
      });
      return denied;
    }
    const result = args.result;
    if (!result || result.confirmed !== true) return denied;
    return { confirmed: true, autoApprove: result.autoApprove === true };
  };
}
