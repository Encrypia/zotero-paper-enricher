import assert from 'node:assert/strict';import test from 'node:test';
import {institutionSettings} from '../../src/ui/dom/institution-settings.js';
import type {DomDocument} from '../../src/ui/dom/dom-types.js';
import {FakeDocument,FakeElement} from './helpers/fake-dom.js';
import {createInstitutionAccess} from '../../src/app/adapters/institution-access.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createFakeZotero} from '../integration/helpers/fake-runtime.js';
test('机构通道选择即时保存，重开恢复，非代理模式不显示可编辑代理地址',()=>{
 const prefs=createMemoryPrefAccess(),access=createInstitutionAccess(prefs,createFakeZotero()),doc=new FakeDocument();
 const host=institutionSettings(doc as unknown as DomDocument,access) as unknown as FakeElement,select=host.findAll(n=>n.tag==='select')[0]!;
 select.value='cstcloud';select.fire('change');assert.equal(access.read().provider,'cstcloud');
 const reopened=institutionSettings(doc as unknown as DomDocument,access) as unknown as FakeElement;assert.equal(reopened.findAll(n=>n.tag==='select')[0]!.value,'cstcloud');
 const checkbox=reopened.findAll(n=>n.getAttribute('type')==='checkbox')[0]!;assert.equal(checkbox.disabled,true);
 assert.equal(reopened.children[2]!.hidden,true);
});
