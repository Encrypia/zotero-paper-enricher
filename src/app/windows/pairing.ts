import { currentWindow } from '../../ui/dom/dom-types.js';
import type { PairingDialogArgs } from '../adapters/pairing-dialog.js';

/**
 * 配对确认窗口脚本。
 *
 * 结果通过 `window.arguments[0].result` 回传给打开方：
 * `{ confirmed, autoApprove }`。关闭窗口（含点 X）一律视为拒绝。
 */
const win = currentWindow();
const doc = win?.document ?? null;
const args = (win?.arguments?.[0] as PairingDialogArgs | undefined) ?? null;

function el(id: string) {
  return doc?.getElementById(id) ?? null;
}

function setText(id: string, text: string): void {
  const node = el(id);
  if (node) node.textContent = text;
}

if (!args) {
  setText('pair-client', '缺少参数，无法确认');
} else {
  setText('pair-client', args.clientName?.trim() || '（未提供名称）');
  setText('pair-address', args.remoteAddress?.trim() || '未知');
  setText('pair-permissions', args.permissions.length ? args.permissions.join('、') : '（无）');
}

function finish(confirmed: boolean): void {
  if (args) {
    const auto = el('pair-auto') as { checked?: boolean } | null;
    args.result = { confirmed, autoApprove: confirmed && auto?.checked === true };
  }
  win?.close?.();
}

el('btn-allow')?.addEventListener('click', () => finish(true));
el('btn-deny')?.addEventListener('click', () => finish(false));

// Esc 或点窗口关闭按钮：按拒绝处理，绝不留一个"没回应"的挂起请求。
win?.addEventListener?.('unload', () => {
  if (args && !args.result) args.result = { confirmed: false, autoApprove: false };
});
