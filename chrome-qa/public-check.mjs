// Production smoke test in a clean browser profile. A freshly generated,
// unregistered fixture MUST be rejected. Never use a live credential or
// contact personal Drive, Naver, a staff invitation or a write endpoint.
import {chromium} from 'playwright';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
const staff='https://yeomyeong-team.hulkhogun.chatgpt.site';
const owner='https://mrfseeker-commits.github.io';
const base=owner+'/run/yeomyeong/';
const api=staff+'/api/team';
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});
console.log('Chrome',browser.version());
let step='start',posts=0,blocked=0,errors=0;
try{
  const ctx=await browser.newContext({serviceWorkers:'block',locale:'ko-KR',acceptDownloads:false});
  await ctx.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());
    if(!url.username&&!url.password&&!r.redirectedFrom()){
      const publicFeed=url.origin===owner&&(/^\/run\/(weather_data|training_schedule)\.json$/.test(url.pathname)||/^\/run\/assets\/training\/current\/[a-z]+\.webp$/.test(url.pathname));
      if(r.method()==='GET'&&(url.origin===staff||url.href.startsWith(base)||publicFeed)&&
         !url.pathname.includes('/api/')&&!url.pathname.endsWith('/yeomyeong/'))return route.continue();
      if(url.href===api&&r.method()==='OPTIONS')return route.continue();
      if(url.href===api&&r.method()==='POST'&&!posts){
        const data=r.postDataJSON();
        if(data.op==='list'&&Object.keys(data).sort().join(',')==='op,token'){
          posts++;return route.continue();
        }
      }
    }
    blocked++;return route.abort();
  });
  const p=await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on('pageerror',e=>{errors++;console.log('Page error',e.name,e.message.slice(0,120))});
  p.on('console',m=>{if(m.type()==='error')console.log('Page console',m.text().slice(0,180))});
  p.on('response',r=>{if(r.status()>=400||r.url().endsWith('.mjs')||r.url().includes('.mjs?'))console.log('Asset',new URL(r.url()).pathname.split('/').pop(),r.status(),r.headers()['content-type'])});
  p.on('requestfailed',r=>console.log('Request failed',r.method(),new URL(r.url()).pathname.split('/').pop(),r.failure()?.errorText?.slice(0,40)));
  step='staff';
  const top=await p.goto(staff+'/');assert.equal(top.status(),200);
  const coop=top.headers()['cross-origin-opener-policy']||'none';console.log('Staff window policy',coop);
  await p.locator('#teamState').filter({hasText:'일회용 초대 파일'}).waitFor();
  assert(await p.locator('#workspace').isHidden());assert.equal(await p.locator('#ownerFile').count(),0);
  console.log('PASS Staff locked before invitation');
  step='bridge';
  assert.equal((await p.goto(base+'staff-naver-bridge.html')).status(),200);
  await p.locator('#message').filter({hasText:'운영진 출석 창에서 로그인을 시작'}).waitFor();
  assert(await p.locator('#continue').isDisabled());console.log('PASS Standalone Naver bridge inert');
  step='owner';
  assert.equal((await p.goto(base+'owner.html')).status(),200);
  await p.locator('#ownerGate').waitFor();assert(await p.locator('#ownerArea').isHidden());
  console.log('PASS Owner gate closed on arrival');
  step='CORS';
  await p.locator('#ownerIn').click();
  await p.locator('#ownerError').filter({hasText:'최고관리자 파일'}).waitFor({timeout:6000});
  console.log('PASS Admin script ready');
  const reply=p.waitForResponse(r=>r.url()===api&&r.request().method()==='POST');
  await p.setInputFiles('#ownerFile',{name:'unregistered-test.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({type:'ym-owner-v1',secret:randomBytes(32).toString('hex')}))});
  await p.locator('#ownerIn').click();
  const response=await reply;
  console.log('API status',response.status(),'exact CORS',response.headers()['access-control-allow-origin']===owner);
  assert.equal(response.status(),200);assert.equal(response.headers()['access-control-allow-origin'],owner);
  const data=await response.json();
  assert(data.ok===false&&data.code==='denied'&&!data.devices);console.log('PASS explicit denial and no device records');
  await p.locator('#ownerError').filter({hasText:'최고관리자 파일'}).waitFor();
  assert(await p.locator('#ownerArea').isHidden());
  assert.equal(posts,1);assert.equal(blocked,0);assert.equal(errors,0);
  console.log('PASS Production CORS, unregistered administrator denied, no Drive or cafe requests');
}catch(e){console.log('FAIL',step,e.name,{posts,errors,blocked});process.exitCode=1}
finally{await browser.close()}
