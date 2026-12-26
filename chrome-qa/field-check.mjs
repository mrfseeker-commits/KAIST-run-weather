// Uses the public build on its two production origins with an isolated, short-lived
// database namespace. No live owner, personal link, invitations or cafe account.
import {fileURLToPath} from 'node:url';
import {readFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {runFlow} from './flow.mjs';
import {chromium} from 'playwright';
for(const k of ['DEBUG','PWDEBUG','PLAYWRIGHT_DEBUG_LOG'])delete process.env[k];
const fixture=join(process.env.RUNNER_TEMP,'field-fixture.json');
const {cap,verifier,secret}=JSON.parse(readFileSync(fixture,'utf8'));unlinkSync(fixture);
const check=(v,tag)=>{if(!v)throw Error(tag)};
const rh=()=>randomBytes(32).toString('hex');
const sha=x=>createHash('sha256').update(x).digest('hex');
check(verifier===sha(sha('ym-owner-auth/v1/'+secret))&&/^[a-f0-9]{64}$/.test(cap),'identity');
const marker=sha(cap+':'+verifier);
const site='https://yeomyeong-team.hulkhogun.chatgpt.site',gh='https://mrfseeker-commits.github.io';
const base=gh+'/run/yeomyeong/',api=site+'/api/team',field=api+'?field=ym261226';
const driveURL=readFileSync(new URL('../yeomyeong/drive.mjs',import.meta.url),'utf8').match(/const endpoint='([^']+)'/)[1];
const asset=n=>fileURLToPath(new URL('./fixtures/'+n,import.meta.url));
const auth=rh(),link='YM1.'+auth+'.'+rh();
let browser,owner,staff,active=false,drained=false,failed=false,writes=0,reads=0,rev='',blob='',blocked=0,errors=0;
let step='pairing',routeIssue='',modelReady=false;
const calls={},authority=new Set(['list','invite','publish','revoke','inbox','review','finish']);
const limited=new Set(['redeem','read','propose']);
const lab={models:asset('models.bin'),photoA:asset('a.jpg'),photoB:asset('b.jpg'),photoC:asset('c.jpg'),
  photoD:asset('d.jpg'),stats:()=>({writes})};
async function control(action){
  const r=await fetch(field,{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(12000),
    headers:{Origin:gh,'Content-Type':'application/json'},body:JSON.stringify({action,cap,verifier})});
  if(r.status!==200)return null;
  const x=await r.json();check(x.run===marker&&x.ok===true,'unverified control reply');return x;
}
async function awaitIsolation(){
  for(let i=0;i<120;i++){
    const ok=await control('ready').catch(()=>null);
    if(ok){active=true;return}
    await wait(4500);
  }
  throw Error('No isolated service');
}
async function drain(){
  for(let i=0;i<4;i++){
    const check=await control('empty').catch(()=>null);
    if(check?.empty===true){
      console.log('PASS isolated tables empty after cleanup',check.counts.join(','));drained=true;return;
    }
    await wait(1500);
  }
  throw Error('cleanup');
}
async function mockDrive(route,req){
  const b=req.postDataJSON();
  check(b.auth===auth,'bad fixture');
  let out;
  if(b.action==='read'){
    reads++;
    out=b.known&&b.known===rev?{ok:true,rev,unchanged:true}:{ok:true,rev,data:blob};
  }else{
    check(b.action==='write'&&b.expected===rev&&b.data.startsWith('YMDB1.'),'unexpected Drive operation');
    blob=b.data;rev='field-'+(++writes);out={ok:true,rev};
  }
  return route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':gh,'Cache-Control':'no-store'},json:out});
}
async function teamRequest(route,req,priv){
  const data=req.postDataJSON(),origin=priv?gh:site;
  check(active&&!drained&&req.headers().origin===origin,'scope');
  check((priv?authority:limited).has(data.op),'role');
  if(priv)check(sha(data.token)===verifier,'wrong owner');
  const raw=req.postData();
  check(![secret,cap,auth,'가상회원','"references"','"members"','"crop"','"vec"'].some(v=>raw.includes(v)),'plaintext');
  if(data.op==='propose')check(Object.keys(data).sort().join()=='box,id,op,rid,seq,token','proposal');
  calls[data.op]=(calls[data.op]||0)+1;
  // A direct request to the ordinary API can never occur. The released
  // unmodified Worker rejects the query, and the outer envelope has no op.
  const response=await route.fetch({url:field,method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    postData:JSON.stringify({action:'request',cap,verifier,data}),maxRedirects:0,maxRetries:0,timeout:14000});
  try{
    check(response.status()===200&&response.headers()['access-control-allow-origin']===origin,'HTTP');
    const reply=await response.json();check(reply.run===marker&&typeof reply.output?.ok==='boolean','scope marker');
    if(!reply.output.ok)console.log('Team reply',data.op,reply.output.code);
    return await route.fulfill({status:200,headers:{'Access-Control-Allow-Origin':origin,'Cache-Control':'no-store'},json:reply.output});
  }finally{await response.dispose()}
}
async function tab(priv){
  const ctx=await browser.newContext({locale:'ko-KR',serviceWorkers:'block',acceptDownloads:priv,
    viewport:priv?{width:1280,height:960}:{width:390,height:844}});
  await ctx.routeWebSocket('**/*',s=>{blocked++;return s.close()});
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    try{
      check(!u.username&&!u.password&&!req.redirectedFrom(),'redirect');
      if(method==='GET'){
        if(priv&&!modelReady&&u.href===base+'fixture-model.bin'){
          modelReady=true;return await route.fulfill({path:lab.models,contentType:'application/octet-stream'});
        }
        const prefix=priv?base:site+'/';
        const localAsset=u.href.startsWith(prefix)&&/^[a-z0-9.-]+\.(?:mjs|css|png|svg)$/.test(u.pathname.slice(new URL(prefix).pathname.length));
        const entry=priv?base+'owner.html':site+'/';
        const feed=u.origin===(priv?gh:site)&&/^\/(?:run\/)?(?:(?:weather_data|training_schedule)\.json|assets\/training\/current\/[a-z]+\.webp)$/.test(u.pathname);
        if(localAsset||u.href===entry||feed)return await route.continue();
      }
      if(method==='OPTIONS'&&[driveURL,api].includes(u.href))return await route.fulfill({status:204,headers:{
        'Access-Control-Allow-Origin':priv?gh:site,'Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST'}});
      if(priv&&method==='POST'&&u.href===driveURL)return await mockDrive(route,req);
      if(method==='POST'&&u.href===api)return await teamRequest(route,req,priv);
      throw Error('target blocked');
    }catch(e){
      routeIssue=e.stack?.match(/field-check.mjs:\d+/)?.[0]||'network';
      console.log('Blocked request',method,priv?'owner':'staff',routeIssue);
      blocked++;return route.abort().catch(()=>{});
    }
  });
  const page=await ctx.newPage();page.setDefaultTimeout(35000);
  page.on('pageerror',e=>{errors++;console.log('PAGE ERROR',priv,e.name,e.stack?.match(/[a-z.-]+\.mjs:\d+/)?.[0])});
  page.on('requestfailed',r=>console.log('Network event',r.method(),new URL(r.url()).pathname.split('/').pop().slice(-22),r.failure()?.errorText?.slice(0,38)));
  const entry=priv?base+'owner.html':site+'/';
  for(let i=0;i<3;i++){
    try{
      const r=await page.goto(entry,{waitUntil:'load',timeout:42000});check(r.ok()&&page.url()===entry,'entry');
      if(priv){
        await page.click('#ownerIn',{timeout:5500});
        await page.locator('#ownerError').filter({hasText:'최고관리자 파일'}).waitFor({timeout:6000});
      }else await page.locator('#teamState').filter({hasText:'일회용 초대 파일'}).waitFor({timeout:7000});
      return page;
    }catch(e){if(i===2)throw e}
  }
}
try{
  console.log('Waiting for one-run isolated storage');
  await awaitIsolation();
  const ready=await control('status');check(ready?.empty,'nonempty test storage');
  console.log('PASS empty, verified namespace',ready.counts.join(','));
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync']});
  console.log('Chrome',browser.version());
  step='public builds';owner=await tab(true);staff=await tab(false);
  console.log('PASS both gates, two clean contexts',owner.url(),staff.url());
  step='synthetic seed';
  await owner.evaluate(async text=>{
    const V=await import('./vault.mjs?v=ym10'),D=await import('./drive.mjs?v=ym14'),P=await import('./models.mjs');
    if(await V.loadVault()||await D.loadLink()||await P.hasAssets())throw Error('nonempty fresh context');
    await P.importModels(await (await fetch('./fixture-model.bin')).blob());
    let g=V.createGallery();for(const name of ['가상회원가','가상회원나','가상회원다'])g=V.addMember(g,name);
    const link=await D.pair(text);await V.saveVault(g);await D.upload(link,'',g);await D.saveLink({...link,base:g});
  },link);
  check(writes===1&&modelReady,'bootstrap');
  step='test owner';
  await owner.setInputFiles('#ownerFile',{name:'field-test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({type:'ym-owner-v1',secret}))});
  await owner.click('#ownerIn');step='UI';
  const report=await runFlow({owner,staff,lab,isolated:true});
  const end=await control('status');
  console.log('Flow metrics',JSON.stringify(report),'isolated rows',end?.counts.join(','));
  check(end?.counts[0]===1&&end.counts[2]===0,'remote revocation');
  check(blocked===0&&errors===0&&calls.invite===1&&calls.propose===2&&calls.revoke===1&&calls.finish>=2&&calls.review>=1&&calls.publish>=3&&calls.redeem===1,'checks');
  console.log('PASS Chrome live flow, no external Drive, cafe, credential or roster requests');
}catch(e){
  failed=true;
  console.log('FIELD FAIL',step,e.name,e.stack?.match(/(?:flow|field-check).mjs:\d+:\d+/g)?.slice(0,4),{errors,blocked,routeIssue});
  for(const p of [owner,staff])if(p&&!p.isClosed()){
    const info=await p.locator('#ownerError,#teamState,#title,#badge,#status,#syncStatus,#teamMsg,#requestCount,#inboxMessage,#reviewTitle,#compareResults,#toast,#panel .error').allTextContents().catch(()=>[]);
    console.log('Synthetic screen',info.map(x=>x.replace(/[^가-힣0-9 ·…]/g,'').replace(/\d{5,}/g,'').slice(0,80)));
  }
}finally{
  try{await browser?.close()}catch{failed=true}
  console.log('Team operations',JSON.stringify(calls),'mock Drive reads and writes',reads,writes,'unexpected traffic',blocked);
  if(active)try{await drain()}catch{console.error('CLEANUP FAILED');failed=true}
  if(failed||!drained)process.exitCode=1;
}
