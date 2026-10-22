var chromeHandle, scope, PaperEnricher;
var ADDON_ID = 'paper-enricher@local.research';

async function startup(data) {
  await Zotero.initializationPromise;
  const rootURI = data.rootURI || data.resourceURI.spec;
  const aom = Components.classes['@mozilla.org/addons/addon-manager-startup;1'].getService(Components.interfaces.amIAddonManagerStartup);
  chromeHandle = aom.registerChrome(Services.io.newURI(rootURI + 'manifest.json'), [['content', 'paper-enricher', rootURI + 'content/']]);
  scope = {Zotero, Services, console};
  Services.scriptloader.loadSubScript(rootURI + 'core.js', scope);
  Services.scriptloader.loadSubScript(rootURI + 'main.js', scope);
  PaperEnricher = scope.PaperEnricher;
  PaperEnricher.start();
}
function onMainWindowLoad({window}) { PaperEnricher?.addMenu(window); }
function onMainWindowUnload({window}) { PaperEnricher?.removeMenu(window); }
function shutdown(data, reason) {
  PaperEnricher?.stop();
  chromeHandle?.destruct();
  PaperEnricher = scope = chromeHandle = undefined;
}
function install() {}
function uninstall() {}
