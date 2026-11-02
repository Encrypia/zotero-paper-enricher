import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryPrefAccess } from '../../src/app/adapters/prefs.js';
import { AI_HEADER_KEY, SCAN_HEADER_KEY, createHeaderSelectionStore } from '../../src/app/adapters/header-selection.js';
import { createScanController } from '../../src/ui/scan-controller.js';
import { createAiController } from '../../src/ui/ai-controller.js';
import { createMemoryPreferenceStore } from '../../src/ui/settings-state.js';
import { columnEnabled, SCAN_COLUMNS } from '../../src/ui/types.js';
import { createMockServices } from '../../src/contracts/mocks/index.js';

function reopen(serialized: string) {
  return createHeaderSelectionStore(createMemoryPrefAccess(JSON.parse(serialized)));
}
test('逐列取消立即保存，新窗口和重载的偏好存储恢复全部 false', () => {
  const prefs=createMemoryPrefAccess();const headers=createHeaderSelectionStore(prefs);const services=createMockServices().services;
  const first=createScanController({services,headerSelections:headers});
  for(const def of SCAN_COLUMNS) first.toggleColumn(def.key,false);
  first.dispose();
  const disk=JSON.stringify(Object.fromEntries(prefs.values));
  const second=createScanController({services,headerSelections:reopen(disk)});
  for(const def of SCAN_COLUMNS) assert.equal(columnEnabled(second.state.fields,def.key),false);
  second.toggleColumn('referenced',true);second.toggleColumn('quartile',true);
  assert.equal(columnEnabled(second.state.fields,'citing'),false);
  assert.equal(columnEnabled(second.state.fields,'impactFactor'),false);
  second.dispose();
});
test('恢复默认选项会保存默认值；不覆盖 AI 选择、来源或密钥配置引用', () => {
  const prefs=createMemoryPrefAccess({'ui.preferences':'{"aiConfig":{"providerId":"opencode-go"}}'});
  const headers=createHeaderSelectionStore(prefs);headers.writeAi({note:false,keywords:true,useFulltext:true,autoAcceptTerms:false});
  const before=prefs.get('ui.preferences');const c=createScanController({services:createMockServices().services,headerSelections:headers});
  c.toggleColumn('country',false);c.resetOptions();c.dispose();
  const again=createHeaderSelectionStore(prefs);
  for(const def of SCAN_COLUMNS)assert.equal(columnEnabled(again.readScan(),def.key),def.key!=='referenceOrder');
  assert.deepEqual(again.readAi(),{note:false,keywords:true,useFulltext:true,autoAcceptTerms:false});assert.equal(prefs.get('ui.preferences'),before);
});
test('AI 简记、标签、全文选择立即保存，重开不读取材料或发 AI 请求', () => {
  const prefs=createMemoryPrefAccess();const mock=createMockServices();const preferences=createMemoryPreferenceStore();
  const c=createAiController({services:mock.services,preferences,headerSelections:createHeaderSelectionStore(prefs)});
  c.setOutput('note',false);c.setOutput('keywords',false);c.setUseFulltext(true);c.dispose();
  const second=createAiController({services:mock.services,preferences,headerSelections:reopen(JSON.stringify(Object.fromEntries(prefs.values)))});
  assert.deepEqual(second.state.outputs,{note:false,keywords:false});assert.equal(second.state.useFulltext,true);
  assert.equal(mock.recorder.countOf('ai','previewMaterials'),0);assert.equal(mock.recorder.countOf('notes','buildNote'),0);
  second.dispose();
});
test('损坏和旧格式偏好安全回退，字符串 false 不作为布尔值；真实 false 保留', () => {
  const prefs=createMemoryPrefAccess({[SCAN_HEADER_KEY]:'null',[AI_HEADER_KEY]:'invalid json'});let h=createHeaderSelectionStore(prefs);
  assert.equal(columnEnabled(h.readScan(),'abstract'),true);assert.deepEqual(h.readAi(),{note:true,keywords:true,useFulltext:false,autoAcceptTerms:false});
  prefs.set(SCAN_HEADER_KEY,JSON.stringify({citing:false,referenced:'false'}));prefs.set(AI_HEADER_KEY,JSON.stringify({note:false,keywords:'false',useFulltext:'true'}));h=createHeaderSelectionStore(prefs);
  assert.equal(columnEnabled(h.readScan(),'citing'),false);assert.equal(columnEnabled(h.readScan(),'referenced'),true);
  assert.deepEqual(h.readAi(),{note:false,keywords:true,useFulltext:false,autoAcceptTerms:false});
});
test('文献与排序独立保存，新排序默认关闭，旧文献开关不变',()=>{
 const prefs=createMemoryPrefAccess({[SCAN_HEADER_KEY]:JSON.stringify({referenced:true,citing:false})}),headers=createHeaderSelectionStore(prefs);
 assert.equal(columnEnabled(headers.readScan(),'referenced'),true);assert.equal(columnEnabled(headers.readScan(),'referenceOrder'),false);
 const first=createScanController({services:createMockServices().services,headerSelections:headers});first.toggleColumn('referenced',false);first.toggleColumn('referenceOrder',true);first.dispose();
 const second=reopen(JSON.stringify(Object.fromEntries(prefs.values)));assert.equal(columnEnabled(second.readScan(),'referenced'),false);assert.equal(columnEnabled(second.readScan(),'referenceOrder'),true);assert.equal(columnEnabled(second.readScan(),'citing'),false);
});
