import assert from 'node:assert/strict';import test from 'node:test';
import {institutionSettings} from '../../src/ui/dom/institution-settings.js';
import type {DomDocument} from '../../src/ui/dom/dom-types.js';
import {FakeDocument,FakeElement} from './helpers/fake-dom.js';
import {createInstitutionAccess} from '../../src/app/adapters/institution-access.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createCstVault} from '../../src/app/adapters/cst-vault.js';
import {createCstBatch} from '../../src/app/adapters/cst-batch.js';
import {createFakeZotero} from '../integration/helpers/fake-runtime.js';

test('机构设置只保留选择、账号、密码、保存、测试、认证状态；回车保存为密文',async()=>{
 const prefs=createMemoryPrefAccess(),vault=createCstVault(prefs,()=>({encryptString:s=>Buffer.from(s).toString('base64'),decryptString:s=>Buffer.from(s,'base64').toString()}));let tests=0,message='机构认证通过';
 const cst=createCstBatch({prefs,vault,gateway:{async attempt(){throw Error('Settings must not download')},openVerification(){},dispose(){},async testAuthentication(){tests++;return message}},selected:()=>[],currentCollection:()=>null,list:async()=>[]});
 const access=createInstitutionAccess(prefs,createFakeZotero(),cst),doc=new FakeDocument();const host=institutionSettings(doc as unknown as DomDocument,access) as unknown as FakeElement;
 // 按钮由「文字 + 状态图标 span」组成：比较按钮文字时把图标那种窄字符去掉。
 assert.deepEqual(host.findAll(n=>n.tag==='button').map(n=>n.textContent.replace(/\s*[?√×!]+$/u,'')),['保存','测试']);assert.equal(host.findAll(n=>n.getAttribute('type')==='checkbox').length,0);assert.equal(host.findAll(n=>n.tag==='progress').length,0);
 const select=host.findAll(n=>n.tag==='select')[0]!;select.value='cstcloud';select.fire('change');
 const account=host.findAll(n=>n.getAttribute('aria-label')==='机构账号')[0]!,password=host.findAll(n=>n.getAttribute('aria-label')==='机构密码')[0]!;
 const save=host.buttonByText('保存')!,check=host.buttonByText('测试')!;
 assert.equal(save.getAttribute('data-state'),'unknown');assert.equal(check.children[0]!.textContent,' ?');assert.match(check.children[0]!.getAttribute('style')!,/#0969da/);
 account.value='dummy@example.invalid';password.value='local-dummy';password.fire('keydown',{key:'Enter'});
 assert.equal(cst.credentialStatus().saved,true);assert.equal(cst.credentialStatus().autoLogin,true);assert.equal(password.value,'');assert.ok(!JSON.stringify([...prefs.values]).includes('local-dummy'));
 assert.equal(save.children[0]!.textContent,' √');assert.match(save.children[0]!.getAttribute('style')!,/#1a7f37/);assert.equal(check.getAttribute('data-state'),'unknown');
 host.buttonByText('测试')!.fire('click');await new Promise(r=>setImmediate(r));assert.equal(tests,1);assert.equal(host.findAll(n=>n.getAttribute('aria-label')==='认证状态')[0]!.textContent,'机构认证通过');
 assert.equal(check.getAttribute('data-state'),'success');
 message='待完成机构登录';check.fire('click');await new Promise(r=>setImmediate(r));assert.equal(check.getAttribute('data-state'),'unknown');
 message='机构认证服务异常';check.fire('click');await new Promise(r=>setImmediate(r));assert.equal(check.children[0]!.textContent,' x');assert.match(check.children[0]!.getAttribute('style')!,/#cf222e/);
 password.value='changed-dummy';password.fire('input');assert.equal(save.getAttribute('data-state'),'unknown');assert.equal(check.getAttribute('data-state'),'unknown');assert.equal(check.disabled,true);
 save.fire('click');assert.equal(save.getAttribute('data-state'),'failure');assert.equal(check.getAttribute('data-state'),'unknown');
 const reopened=institutionSettings(doc as unknown as DomDocument,access) as unknown as FakeElement;assert.equal(reopened.findAll(n=>n.tag==='select')[0]!.value,'cstcloud');assert.equal(reopened.findAll(n=>n.getAttribute('type')==='password')[0]!.value,'');
});
