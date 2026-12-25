const CACHE='yeomyeong-training-ui-v1.5.2';
const SHELL=['./','./index.html','./app.css?v=ym10','./app.mjs?v=ym12','./album.mjs','./cafe-auth.mjs','./icon.svg?v=ym3','./icon192.png?v=ym3','./icon512.png?v=ym3','./sunrise.svg','./app.webmanifest','./core.mjs','./vault.mjs','./vault.mjs?v=ym8','./merge.mjs','./drive.mjs','./sync.mjs','./pack.mjs','./ort.wasm.bundle.min.mjs','./ort-wasm-simd-threaded.mjs'];
const urls=new Set(SHELL.map(path=>new URL(path,self.registration.scope).href));
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await cache.addAll([...urls].map(url=>new Request(url,{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const name of await caches.keys())if(name.startsWith('yeomyeong-training-ui-')&&name!==CACHE)await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  if(event.request.method==='GET'&&urls.has(event.request.url))event.respondWith((async()=>{
    const cache=await caches.open(CACHE);return await cache.match(event.request)||fetch(event.request);
  })());
});
