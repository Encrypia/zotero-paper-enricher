import type { AiController } from '../../ui/ai-controller.js';
import type { TermLibrary } from '../../ui/terms.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import { mountTermsWindow } from '../../ui/dom/terms-window.js';
import { mountKeywordCatalogWindow } from '../../ui/dom/keyword-catalog-window.js';
import type { KeywordCatalog } from '../../ui/keyword-catalog.js';

const win = currentWindow();
const args = win?.arguments?.[0] as { controller?: AiController; termLibrary?: TermLibrary; keywordCatalog?: KeywordCatalog } | undefined;
if (args?.keywordCatalog && win) {
  const doc=win.document;
  const catalog=doc.getElementById('keyword-catalog'),pending=doc.getElementById('pending-terms');
  if(catalog)catalog.hidden=false;if(pending)pending.hidden=true;
  const dispose=mountKeywordCatalogWindow({doc,catalog:args.keywordCatalog});
  win.addEventListener('unload',dispose);
} else if (args?.controller && args.termLibrary) {
  const dispose = mountTermsWindow({ controller: args.controller, termLibrary: args.termLibrary });
  win?.addEventListener('unload', dispose);
} else {
  const status = win?.document.getElementById('status'); if (status) status.textContent = '请从 AI 总结窗口打开新词容器。';
}
