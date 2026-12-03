import assert from 'node:assert/strict';import test from 'node:test';
import {institutionSettings,disposeInstitutionSettings} from '../../src/ui/dom/institution-settings.js';
import type {DomDocument} from '../../src/ui/dom/dom-types.js';
import {FakeDocument,FakeElement} from './helpers/fake-dom.js';
import {createInstitutionAccess} from '../../src/app/adapters/institution-access.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';
import {createCstVault} from '../../src/app/adapters/cst-vault.js';
import {createCstBatch} from '../../src/app/adapters/cst-batch.js';
import {createFakeZotero} from '../integration/helpers/fake-runtime.js';

test('机构认证四行布局：渠道 / 账号+保存 / 密码+测试 / 外部浏览器并发数，按钮内圆点表示状态',async()=>{
 const prefs=createMemoryPrefAccess(),vault=createCstVault(prefs,()=>({encryptString:s=>Buffer.from(s).toString('base64'),decryptString:s=>Buffer.from(s,'base64').toString()}));let tests=0,message='机构认证通过（会话有效）';
 const cst=createCstBatch({prefs,vault,gateway:{async attempt(){throw Error('Settings must not download')},openVerification(){},dispose(){},async testAuthentication(){tests++;return message}},selected:()=>[],currentCollection:()=>null,list:async()=>[]});
 const access=createInstitutionAccess(prefs,createFakeZotero(),cst as unknown as Parameters<typeof createInstitutionAccess>[2]),doc=new FakeDocument();
 const host=institutionSettings(doc as unknown as DomDocument,access) as unknown as FakeElement;
 const rows=host.findAll(n=>n.className==='institution-setting-row');assert.equal(rows.length,4,'渠道、账号、密码、外部浏览器并发数各占一行');
 assert.equal(rows[0]!.children[0]!.textContent,'认证渠道');assert.equal(rows[1]!.children[0]!.textContent,'账号');assert.equal(rows[2]!.children[0]!.textContent,'密码');
 assert.equal(rows[3]!.children[0]!.textContent,'外部浏览器');
 assert.equal(rows[1]!.children[2]!.textContent,'保存');assert.equal(rows[2]!.children[2]!.textContent,'测试');
 assert.deepEqual(host.findAll(n=>n.tag==='button').map(n=>n.textContent),['保存','测试','获取']);
 assert.equal(host.findAll(n=>n.getAttribute('aria-label')==='认证状态').length,0,'不再有常驻认证状态文字');
 const checkboxes=host.findAll(n=>n.getAttribute('type')==='checkbox');assert.equal(checkboxes.length,1);assert.equal(checkboxes[0]!.getAttribute('aria-label'),'开启浏览器下载PDF检测');
 const concurrency=rows[3]!.children[1]!;
 assert.equal(concurrency.getAttribute('type'),'number');assert.equal(concurrency.value,'3','默认同时打开 3 个外部浏览器');
 concurrency.value='5';concurrency.fire('change');assert.equal(access.externalConcurrency?.(),5);
 assert.equal(prefs.values.get('fulltext.externalConcurrency'),'5','并发数写进 prefs');
 concurrency.value='99';concurrency.fire('change');assert.equal(access.externalConcurrency?.(),10,'上限 10');
 assert.equal(concurrency.value,'10');
 concurrency.value='0';concurrency.fire('change');assert.equal(access.externalConcurrency?.(),1,'下限 1');
 assert.equal(concurrency.value,'1');
 concurrency.value='4';concurrency.fire('change');

 const select=rows[0]!.children[1]!;select.value='cstcloud';select.fire('change');
 const account=rows[1]!.children[1]!,password=rows[2]!.children[1]!;
 const save=rows[1]!.children[2]!,check=rows[2]!.children[2]!;
 assert.equal(save.getAttribute('data-state'),'unknown');assert.equal(check.getAttribute('data-state'),'unknown');
 assert.equal(save.children[0]!.textContent,'','按钮里只有圆点，没有问号/勾叉文字');
 assert.match(check.children[0]!.getAttribute('style')!,/#b8bdc4/,'未测试是灰点');

 account.value='dummy@example.invalid';password.value='local-dummy';password.fire('keydown',{key:'Enter'});
 assert.equal(cst.credentialStatus().saved,true);assert.equal(cst.credentialStatus().autoLogin,true);
 assert.equal(password.value,'local-dummy','保存后密码保留便于修改');assert.equal(account.value,'dummy@example.invalid');
 assert.ok(!JSON.stringify([...prefs.values]).includes('local-dummy'),'密钥只进加密库，不进 prefs');
 assert.equal(save.getAttribute('data-state'),'success');assert.match(save.children[0]!.getAttribute('style')!,/#1a7f37/,'已保存亮绿点');

 check.fire('click');await new Promise(r=>setImmediate(r));
 assert.equal(tests,1);assert.equal(check.getAttribute('data-state'),'success');assert.match(check.children[0]!.getAttribute('style')!,/#1a7f37/);
 assert.equal(cst.authenticationStatus!().verified,true);

 message='待完成机构登录';check.fire('click');await new Promise(r=>setImmediate(r));
 assert.equal(check.getAttribute('data-state'),'unknown');assert.equal(cst.authenticationStatus!().verified,false);

 password.value='changed-dummy';password.fire('input');
 assert.equal(save.getAttribute('data-state'),'unknown');assert.equal(check.getAttribute('data-state'),'unknown');assert.equal(check.disabled,true,'有未保存修改时测试禁用');

 const reopened=institutionSettings(doc as unknown as DomDocument,access) as unknown as FakeElement;
 const again=reopened.findAll(n=>n.className==='institution-setting-row');
 assert.equal(again[0]!.children[1]!.value,'cstcloud');
 assert.equal(again[1]!.children[1]!.value,'dummy@example.invalid','重开时回填账号');
 assert.equal(again[2]!.children[1]!.value,'local-dummy','重开时回填密码');
 assert.equal(again[3]!.children[1]!.value,'4','重开时回填外部浏览器并发数');
 disposeInstitutionSettings(access);cst.dispose();
});
