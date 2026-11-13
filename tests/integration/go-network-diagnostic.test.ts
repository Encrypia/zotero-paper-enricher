import test from 'node:test';import assert from 'node:assert/strict';
import {runRequestedGoDiagnostic,resolveGoProxy} from '../../src/app/adapters/go-network-diagnostic.js';
import {createFakeZotero} from './helpers/fake-runtime.js';
import type {RuntimeMainWindow} from '../../src/app/runtime.js';
test('原生代理解析记录实际路由，不包含代理认证',async()=>{
 const z=createFakeZotero();z.getMainWindow=()=>({ChromeUtils:{importESModule:()=>({Services:{io:{newURI:()=>({})},prefs:{getIntPref:()=>5}}})},Ci:{nsIProtocolProxyService:{}},Cc:{'@mozilla.org/network/protocol-proxy-service;1':{getService:()=>({asyncResolve:(_u:unknown,_f:number,c:{onProxyAvailable:(a:unknown,b:unknown,p:unknown,s:number)=>void})=>c.onProxyAvailable(null,null,{type:'http',host:'127.0.0.1',port:7897,password:'do-not-log'},0)})}}} as unknown as RuntimeMainWindow);
 assert.deepEqual(await resolveGoProxy(z),{mode:5,status:0,chain:[{type:'http',host:'127.0.0.1',port:7897}]});
});
test('无本地一次性标记时不做任何网络诊断',async()=>{
 const z=createFakeZotero();z.File!.getContentsAsync=async()=>'';
 let calls=0;await runRequestedGoDiagnostic(z,async()=>{calls++;return{ok:true,models:[],note:null}});assert.equal(calls,0);
});
