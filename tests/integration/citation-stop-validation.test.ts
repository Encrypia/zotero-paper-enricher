import assert from 'node:assert/strict';
import test from 'node:test';
import {assertNoForbiddenFieldsCooperatively} from '../../src/modules/storage/guards.js';
test('大型引文校验在让出执行时间后立即响应停止，不继续遍历剩余数据',async()=>{
  const controller=new AbortController();const data={edges:Array.from({length:30000},()=>({identity:{doi:'10.1000/test'},value:1}))};
  const start=Date.now();const validation=assertNoForbiddenFieldsCooperatively(data,'引文图',[],controller.signal);
  setTimeout(()=>controller.abort(),1);
  await assert.rejects(validation,/停止|取消/);
  assert.ok(Date.now()-start<300);
});
