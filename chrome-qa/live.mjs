import {chromium} from 'playwright';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const staff='https://yeomyeong-team.hulkhogun.chatgpt.site',base='https://mrfseeker-commits.github.io/run/yeomyeong/';
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});
let failed=0;
try{
 console.log('Chrome',browser.version());
 const ctx=await browser.newContext({locale:'ko-KR',acceptDownloads:false});
 await ctx.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url());
  if(req.method()==='GET'&&!u.pathname.includes('/api/')&&(u.origin===staff||u.href.startsWith(base)||/^https:\/\/mrfseeker-commits\.github\.io\/run\/(weather_data|training_schedule)\.json$/.test(u.href)||u.href.startsWith('https://mrfseeker-commits.github.io/run/assets/training/')))return route.continue();
  failed++;return route.abort();
 });
 const page=await ctx.newPage();
 page.on('pageerror',e=>{failed++;console.log(e.name)});
 page.on('response',r=>{if(r.status()>=400)console.log('HTTP',r.status(),new URL(r.url()).pathname)});
 await page.goto(staff+'/');
 await page.locator('#teamState').filter({hasText:'일회용 초대 링크'}).waitFor();
 assert(await page.locator('#workspace').isHidden());
 const info=await page.evaluate(async()=>{
  const P=await import('./models.mjs');
  const r=await fetch(P.modelPath,{credentials:'omit',cache:'no-store'});
  if(!r.ok)throw Error(String(r.status));
  const file=await r.blob();
  await P.importModels(file);
  if(!await P.loadAssets())throw Error('model check');
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
  return [file.size,digest];
 });
 assert.deepEqual(info,[50128795,'870e74e9fb4ee52f9ee2d5998b0c70438127f044576f22f6d2efe91b7627ba58']);
 console.log('PASS real model download, per-file verification, IndexedDB reload, full SHA-256',info[0]);
 if(process.argv.includes('--owner')){
  await page.goto(base+'staff-naver-bridge.html');
  // Only seed an explicitly empty, disposable Playwright context. Never read any real record.
  const markers=async seed=>page.evaluate(async seed=>{
    const names=[['ym-attendance-local-v1','members','current'],['ym-drive-link-v1','links','owner']];
    if(seed){
      if((await indexedDB.databases()).length)throw Error('not empty');
      const old=await caches.open('yeomyeong-training-ui-v2.1.0');await old.put('./',new Response('mock'));
    }
    for(const [name,table,key] of names)await new Promise((resolve,reject)=>{
      const open=indexedDB.open(name,1);
      open.onupgradeneeded=()=>{if(!seed)throw Error('missing');open.result.createObjectStore(table)};
      open.onerror=()=>reject(Error('open'));
      open.onsuccess=()=>{
        const db=open.result,tx=db.transaction(table,seed?'readwrite':'readonly'),store=tx.objectStore(table);
        const q=seed?store.add('test-only-'+name,key):store.get(key);
        tx.oncomplete=()=>{db.close();if(!seed&&q.result!=='test-only-'+name)reject(Error('changed'));else resolve()};
        tx.onabort=()=>reject(Error('abort'));
      };
    });
    if(!seed&&await caches.has('yeomyeong-training-ui-v2.1.0'))throw Error('old cache');
  },seed);
  await markers(true);
  await page.goto(base);
  await page.waitForURL(base+'owner.html');
  await page.locator('#ownerGate').waitFor();
  await page.waitForFunction(()=>typeof document.getElementById('ownerIn').onclick==='function');
  assert(await page.locator('#ownerArea').isHidden());
  assert.equal(await page.locator('#issue').textContent(),'일회용 초대 링크 만들기');
  assert.equal(await page.locator('#modelsOnly').count(),0);
  console.log('PASS old URL redirects to locked administrator with new invitation UI');
  const result=await page.evaluate(async()=>{const g=await import('./gate.mjs?v=ym15');return await g.checkCache()});
  console.log(result.state,result.title);assert.equal(result.state,'pass');
  await page.goto(base+'index.html?v=ym14');await page.waitForURL(base+'owner.html');
  assert(await page.evaluate(async()=>await (await import('./gate.mjs?v=ym15')).checkRelease()));
  await markers(false);
  console.log('PASS synthetic vault and Drive markers preserved after cache replacement');
  console.log('PASS old bookmark, service worker ownership and release verification');
 }
 assert.equal(failed,0);
 console.log('PASS no sign-in, no Drive, no mutating requests');
}finally{await browser.close()}
