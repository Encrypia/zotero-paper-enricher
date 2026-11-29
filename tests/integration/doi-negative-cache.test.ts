import assert from 'node:assert/strict';import test from 'node:test';
import {createDoiNegativeCache} from '../../src/app/doi-negative-cache.js';
import {createMemoryPrefAccess} from '../../src/app/adapters/prefs.js';

test('全来源无记录负缓存：TTL 过期、清除与容量裁剪',()=>{
 let now=1000;
 const prefs=createMemoryPrefAccess();
 const cache=createDoiNegativeCache(prefs,{ttlMs:100,now:()=>now});
 assert.equal(cache.read('10.1000/zoterotest'),false);
 cache.write('10.1000/zoterotest','所有来源无记录');
 assert.equal(cache.read('10.1000/zoterotest'),true,'TTL 内应命中');
 assert.equal(cache.read('HTTPS://DOI.ORG/10.1000/ZOTEROTEST'),true,'规范化后同一 DOI');
 now+=101;
 assert.equal(cache.read('10.1000/zoterotest'),false,'TTL 过期后应失效');
 cache.write('10.1000/a','x');cache.write('10.1000/b','x');
 assert.equal(cache.size(),2);
 assert.equal(cache.clearAll(),2);
 assert.equal(cache.size(),0);
 assert.equal(cache.read('10.1000/a'),false);
});

test('负缓存最多保留固定条数，丢弃最旧',()=>{
 let now=0;
 const cache=createDoiNegativeCache(createMemoryPrefAccess(),{ttlMs:10_000,maxEntries:2,now:()=>now});
 cache.write('10.1000/a','x');now+=1;
 cache.write('10.1000/b','x');now+=1;
 cache.write('10.1000/c','x');
 assert.equal(cache.size(),2);
 assert.equal(cache.read('10.1000/a'),false,'最旧的被裁剪');
 assert.equal(cache.read('10.1000/c'),true);
});
