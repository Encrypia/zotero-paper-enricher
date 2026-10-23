/* Paper Enricher 0.2.0 bootstrap（Zotero 10 引导式插件入口）。
 *
 * 运行入口只有一个：content/app.js（esbuild 打包的单文件 IIFE）。
 * src/main.js、src/core.js 与 src/content/** 是 0.1.6 的遗留入口，
 * 仍留在仓库里以便回退，但 bootstrap 不再加载它们。
 */
var chromeHandle;
var appScope;
var PaperEnricherRuntime;
var ADDON_ID = 'paper-enricher@local.research';

function resolveRoot(data) {
  if (data.rootURI) return data.rootURI;
  if (data.resourceURI && data.resourceURI.spec) return data.resourceURI.spec;
  throw new Error('无法确定插件根路径（rootURI/resourceURI 都不可用）');
}

function registerChrome(root) {
  var aom = Components.classes['@mozilla.org/addons/addon-manager-startup;1']
    .getService(Components.interfaces.amIAddonManagerStartup);
  return aom.registerChrome(Services.io.newURI(root + 'manifest.json'), [
    ['content', 'paper-enricher', root + 'content/'],
  ]);
}

async function startup(data) {
  await Zotero.initializationPromise;
  try {
    var root = resolveRoot(data);
    chromeHandle = registerChrome(root);
    appScope = { Zotero: Zotero, Services: Services };
    // loadSubScript 的 target 与真实全局不是同一个对象，显式给打包产物一个 self 引用。
    appScope._globalThis = appScope;
    Services.scriptloader.loadSubScript(root + 'content/app.js', appScope);
    PaperEnricherRuntime = appScope.PaperEnricherRuntime;
    if (!PaperEnricherRuntime || typeof PaperEnricherRuntime.startup !== 'function') {
      throw new Error('content/app.js 没有导出 PaperEnricherRuntime.startup');
    }
    await PaperEnricherRuntime.startup(
      { id: ADDON_ID, version: data.version, rootURI: root },
      Zotero,
      Services
    );
  } catch (error) {
    Zotero.logError(error);
    throw error;
  }
}

function onMainWindowLoad({ window }) {
  if (!PaperEnricherRuntime) return;
  try {
    PaperEnricherRuntime.onMainWindowLoad(window);
  } catch (error) {
    Zotero.logError(error);
  }
}

function onMainWindowUnload({ window }) {
  if (!PaperEnricherRuntime) return;
  try {
    PaperEnricherRuntime.onMainWindowUnload(window);
  } catch (error) {
    Zotero.logError(error);
  }
}

async function shutdown() {
  try {
    if (PaperEnricherRuntime) await PaperEnricherRuntime.shutdown();
  } catch (error) {
    Zotero.logError(error);
  } finally {
    if (chromeHandle) chromeHandle.destruct();
    PaperEnricherRuntime = appScope = chromeHandle = undefined;
  }
}

function install() {}

function uninstall() {}
