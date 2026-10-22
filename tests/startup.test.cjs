const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
test('startup exports into explicit target when loader globalThis differs, without console', async () => {
  const nodes = new Map();
  const popup = {appendChild(el) {nodes.set(el.id, el)}};
  const w = {document:{getElementById:id=>id==='zotero-itemmenu'?popup:nodes.get(id),createXULElement:()=>({setAttribute(){},addEventListener(){},remove(){nodes.delete(this.id)}})}};
  let report;
  const Z = {initializationPromise:Promise.resolve(),getMainWindows:()=>[w],logError:e=>{throw e},DataDirectory:{dir:'data'},File:{pathToFile:()=>({path:'data',append(n){this.path+='/'+n}}),putContentsAsync:async(p,s)=>{report=JSON.parse(s)}}};
  let destroyed=false;
  const context = {Zotero:Z,Components:{classes:{'@mozilla.org/addons/addon-manager-startup;1':{getService:()=>({registerChrome:()=>({destruct(){destroyed=true}})})}},interfaces:{amIAddonManagerStartup:{}}},Services:{io:{newURI:x=>x},scriptloader:{loadSubScript(uri,target){
    // Model Gecko loader: globalThis need not be the object passed as target.
    const realm={...target,globalThis:{}};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src',uri.split('/').at(-1)),'utf8'),realm);
  }}}};
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/bootstrap.js'),'utf8'),context);
  await context.startup({rootURI:'file:///test/'});
  assert.ok(Z.PaperEnricher);assert.ok(nodes.has('paper-enricher-menu'));assert.equal(report.appReady,true);assert.equal(report.menuReady,true);assert.equal(report.error,null);
  context.shutdown();assert.equal(Z.PaperEnricher,undefined);assert.equal(nodes.size,0);assert.ok(destroyed);
});
