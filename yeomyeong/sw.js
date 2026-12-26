const CACHE='yeomyeong-training-ui-v2.2.0';
const SHELL=['./','./index.html','./app.css?v=ym10','./app.mjs?v=ym14','./gate.mjs?v=ym15','./album.mjs','./cafe-auth.mjs','./icon.svg?v=ym3','./icon192.png?v=ym3','./icon512.png?v=ym3','./sunrise.svg','./app.webmanifest','./core.mjs','./vault.mjs','./vault.mjs?v=ym10','./preview.mjs?v=ym14','./recovery.mjs?v=ym14','./merge.mjs?v=ym14','./drive.mjs?v=ym14','./sync.mjs?v=ym14','./pack.mjs?v=ym14','./ort.wasm.bundle.min.mjs','./ort-wasm-simd-threaded.mjs'];
const urls=new Set(SHELL.map(path=>new URL(path,self.registration.scope).href));
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await cache.addAll([...urls].map(url=>new Request(url,{cache:'reload'})));
  const entry=await cache.match(self.registration.scope);
  if(!entry?.ok||!(await entry.text()).includes('0;url=./owner.html')){
    await caches.delete(CACHE);
    throw Error('Incomplete Pages release');
  }
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const name of await caches.keys())if(name.startsWith('yeomyeong-training-ui-')&&name!==CACHE)await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const target=event.request.url===new URL('?v=ym14',self.registration.scope).href
    ?self.registration.scope:event.request.url;
  if(event.request.method==='GET'&&urls.has(target))event.respondWith((async()=>{
    const cache=await caches.open(CACHE);return await cache.match(target)||fetch(event.request);
  })());
});

self.addEventListener('message',event=>{
  if(event.data==='ym-release'&&event.ports[0])event.ports[0].postMessage(CACHE);
});
