// Explicit check only. Load neither the app nor any of its modules.
const CACHE='yeomyeong-training-ui-v2.0.0';
const SHELL=['./','./index.html','./app.css?v=ym10','./app.mjs?v=ym13','./album.mjs','./cafe-auth.mjs','./icon.svg?v=ym3','./icon192.png?v=ym3','./icon512.png?v=ym3','./sunrise.svg','./app.webmanifest','./core.mjs','./vault.mjs','./vault.mjs?v=ym9','./preview.mjs?v=ym13','./recovery.mjs?v=ym13','./merge.mjs?v=ym13','./drive.mjs?v=ym13','./sync.mjs?v=ym13','./pack.mjs?v=ym13','./ort.wasm.bundle.min.mjs','./ort-wasm-simd-threaded.mjs'];
const HASH={
  'app.mjs':'f14d1283ef60cebbf231e716d7620de456b3c3733e2175e60e674537dddae0f9',
  'drive.mjs':'692037877ef9be93a690526e6bf1c51b1fbe4536cba2dbc198bf807c83720206',
  'index.html':'f98b01a1b38ae179df9df90392d52c27733b40f7db8ea3fd7190b10b5aa4a6cc',
  'merge.mjs':'20234549492083563c6ec9ff4378833ec3cf93080958bc4a3b0be45dd8dc4e31',
  'pack.mjs':'013ddbb60deece2a9abc65ace6a40020e059addf96d9c19fe2a08ddcbf9e86e0',
  'preview.mjs':'71ec2d8249704b8a6460acbb1d1465dbb79190916b03d3c739e75e8408aca241',
  'recovery.mjs':'7bd8bbb9de4426f5cd8956763f33a06db36897be00bb6299db73ebad42c392ed',
  'sw.js':'1a22b3e14516dff34acf6b794674807c1cfeb0eeac7444186028a4a70efbe7c6',
  'sync.mjs':'9b58d58cc65641a6183aac41b137f3fe043c975e7807ff97f8489198aed5893f',
  'vault.mjs':'0a2872bfe9163ec649abe5a82432749c146235acc71849b58ade67ab28adbbfc'
};
const result=(state,title,detail)=>({state,title,detail});
async function digest(response){
  const hash=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
async function inspect(signal){
  const scope=new URL('../yeomyeong/',location.href).href;
  const worker=new URL('sw.js',scope).href;
  const sw=navigator.serviceWorker;
  if(!sw||!globalThis.caches||!globalThis.crypto?.subtle)
    return result('warn','오프라인 저장소를 확인할 수 없습니다','HTTPS로 연결한 일반 브라우저에서 다시 확인하세요.');
  const response=await fetch(worker,{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal});
  if(!response.ok||await digest(response)!==HASH['sw.js'])
    return result('fail','배포 버전이 다릅니다','서버의 sw.js가 v2.0.0과 일치하지 않아 설치를 중단했습니다.');
  const existing=await sw.getRegistration(scope);
  if(signal.aborted)throw Error();
  const exact=existing?.scope===scope;
  if(exact&&[existing.active,existing.installing,existing.waiting].some(w=>w&&w.scriptURL!==worker))
    return result('warn','다른 서비스 워커가 있습니다','여명 앱 경로의 등록 정보를 변경하지 않았습니다.');
  const reg=exact?existing:await sw.register(worker,{scope,updateViaCache:'none'});
  if(exact&&!reg.installing&&!reg.waiting)await reg.update();
  // navigator.serviceWorker.ready refers to this diagnostic page, outside the app scope.
  while(!signal.aborted&&(reg.installing||reg.waiting||reg.active?.state!=='activated')){
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  if(signal.aborted||reg.scope!==scope||reg.active?.scriptURL!==worker)throw Error();
  if(!await caches.has(CACHE))
    return result('fail','v2.0.0 캐시가 없습니다','인터넷 연결과 기기 저장 공간을 확인한 뒤 다시 시도하세요.');
  const problems=await Promise.all(SHELL.map(async path=>{
    const item=await caches.match(new URL(path,scope).href,{cacheName:CACHE});
    if(!item?.ok)return path;
    const name=path.slice(2).split('?')[0]||'index.html';
    if(HASH[name]&&await digest(item)!==HASH[name])return path;
    return null;
  }));
  const bad=problems.filter(Boolean);
  if(bad.length)return result('fail','캐시 '+bad.length+'개 누락 또는 불일치',bad.slice(0,3).join(', ')+(bad.length>3?' 외 '+(bad.length-3)+'개':''));
  return result('pass','오프라인 캐시 22개 확인','v2.0.0 서비스 워커와 캐시의 시작 화면 및 핵심 모듈이 배포본과 일치합니다.');
}
export async function checkCache(){
  const controller=new AbortController();
  let timer;
  try{
    const timeout=new Promise(resolve=>{
      timer=setTimeout(()=>{
        controller.abort();
        resolve(result('warn','설치 확인 대기 중','잠시 후 다시 확인하세요. 첫 설치에는 시간이 걸릴 수 있습니다.'));
      },45000);
    });
    return await Promise.race([inspect(controller.signal),timeout]);
  }catch{
    return result('warn','캐시 확인을 마치지 못했습니다','인터넷 연결과 브라우저의 사이트 저장 권한을 확인한 뒤 다시 시도하세요.');
  }finally{clearTimeout(timer)}
}
