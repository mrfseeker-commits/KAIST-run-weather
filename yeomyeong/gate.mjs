const CACHE='yeomyeong-training-ui-v2.1.0';
const SHELL=['./','./index.html','./app.css?v=ym10','./app.mjs?v=ym14','./gate.mjs?v=ym14','./album.mjs','./cafe-auth.mjs','./icon.svg?v=ym3','./icon192.png?v=ym3','./icon512.png?v=ym3','./sunrise.svg','./app.webmanifest','./core.mjs','./vault.mjs','./vault.mjs?v=ym10','./preview.mjs?v=ym14','./recovery.mjs?v=ym14','./merge.mjs?v=ym14','./drive.mjs?v=ym14','./sync.mjs?v=ym14','./pack.mjs?v=ym14','./ort.wasm.bundle.min.mjs','./ort-wasm-simd-threaded.mjs'];
const HASH={
  "app.mjs": "13c336a3e8a2aee70238d8d688648928ff50f219109d9dffe2418d556d7094fd",
  "drive.mjs": "42383bc7f005afb7660056a5dde36676fb99d4c9a3858518a649d2f83477de0f",
  "index.html": "93baadd3a0f2cb35142be2ecfd082322596cf4cee57369fa213d2e4a64dc9a1b",
  "merge.mjs": "af4faa8735a0fad44e5ecfe5bbb978e6ec76df5651c9895923a48935afa9a116",
  "pack.mjs": "5a6e51d32465b782a3b3396fc393a841846874406ba48cdd37f953adbeb3fc5d",
  "preview.mjs": "71ec2d8249704b8a6460acbb1d1465dbb79190916b03d3c739e75e8408aca241",
  "recovery.mjs": "3162119a38ad519666a2b77e3e6a50e6fdbfb1d1daf13e30f98da874296456f2",
  "sw.js": "28bfdf8b83894d294644729ac655a59c7f9ddd0cd85689119964d52996135a8c",
  "sync.mjs": "6e6bd04eab5a9026b15c14050d7d07d2041d56266494491faea5552afde37911",
  "vault.mjs": "c76726224d535958ac19b26798cc750ebde8d988cab71da4a541da0d7f68aa3b"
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
    return result('fail','배포 버전이 다릅니다','서버의 sw.js가 v2.1.0과 일치하지 않아 설치를 중단했습니다.');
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
    return result('fail','v2.1.0 캐시가 없습니다','인터넷 연결과 기기 저장 공간을 확인한 뒤 다시 시도하세요.');
  const problems=await Promise.all(SHELL.map(async path=>{
    const item=await caches.match(new URL(path,scope).href,{cacheName:CACHE});
    if(!item?.ok)return path;
    const name=path.slice(2).split('?')[0]||'index.html';
    if(HASH[name]&&await digest(item)!==HASH[name])return path;
    return null;
  }));
  const bad=problems.filter(Boolean);
  if(bad.length)return result('fail','캐시 '+bad.length+'개 누락 또는 불일치',bad.slice(0,3).join(', ')+(bad.length>3?' 외 '+(bad.length-3)+'개':''));
  return result('pass','오프라인 캐시 23개 확인','v2.1.0 서비스 워커와 캐시의 시작 화면 및 핵심 모듈이 배포본과 일치합니다.');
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

// A previously loaded tab may still have an old controller. Verify the
// exact worker serving this entry point before permitting a format change.
export async function checkRelease(){
  if((await checkCache()).state!=='pass')return false;
  const sw=navigator.serviceWorker;
  const scope=new URL('./',location.href).href;
  const reg=await sw.getRegistration(scope);
  if(reg?.scope!==scope||!reg.active||reg.active!==sw.controller)return false;
  const channel=new MessageChannel();
  try{
    return await new Promise(resolve=>{
      const stop=setTimeout(()=>resolve(false),3000);
      channel.port1.onmessage=e=>{
        clearTimeout(stop);
        resolve(e.data===CACHE&&reg.active===sw.controller&&!reg.waiting&&!reg.installing);
      };
      reg.active.postMessage('ym-release',[channel.port2]);
    });
  }catch{return false}finally{channel.port1.close()}
}
