var chromeHandle, scope, PaperEnricher;
var ADDON_ID = 'paper-enricher@local.research';
var addonVersion;
async function recordStartup(error) {
  try {
    const file = Zotero.File.pathToFile(Zotero.DataDirectory.dir);
    file.append('paper-enricher-startup.json');
    const windows = Zotero.getMainWindows();
    await Zotero.File.putContentsAsync(file.path, JSON.stringify({
      version: addonVersion, timestamp: new Date().toISOString(),
      appReady: !!Zotero.PaperEnricher,
      menuReady: windows.some(w => !!w.document.getElementById('paper-enricher-menu')),
      menuLocation: windows.map(w => w.document.getElementById('paper-enricher-menu')?.parentNode?.id).filter(Boolean),
      windowCount: windows.length, error: error ? String(error.stack || error) : null
    }, null, 2));
  } catch (e) { Zotero.logError(e); }
}

async function startup(data) {
  addonVersion = data.version;
  await Zotero.initializationPromise;
  try {
  const rootURI = data.rootURI || data.resourceURI.spec;
  const aom = Components.classes['@mozilla.org/addons/addon-manager-startup;1'].getService(Components.interfaces.amIAddonManagerStartup);
  chromeHandle = aom.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [['content', 'paper-enricher', rootURI + 'content/']]);
  scope = {Zotero, Services};
  // loadSubScript may expose a different globalThis from its target object.
  scope._globalThis = scope;
  Services.scriptloader.loadSubScript(rootURI + 'core.js', scope);
  Services.scriptloader.loadSubScript(rootURI + 'main.js', scope);
  PaperEnricher = scope.PaperEnricher;
  if (!PaperEnricher || !scope.PaperEnricherCore) {
    throw new Error('Paper Enricher scripts did not export to the shared scope');
  }
  await PaperEnricher.start();
  await recordStartup();
  } catch (e) {
    Zotero.logError(e);
    await recordStartup(e);
    throw e;
  }
}
async function onMainWindowLoad({window}) { PaperEnricher?.addMenu(window); await recordStartup(); }
function onMainWindowUnload({window}) { PaperEnricher?.removeMenu(window); }
function shutdown(data, reason) {
  PaperEnricher?.stop();
  chromeHandle?.destruct();
  PaperEnricher = scope = chromeHandle = undefined;
}
function install() {}
function uninstall() {}
