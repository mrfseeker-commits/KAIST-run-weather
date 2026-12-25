// Node.js 24 + Playwright + locally installed Google Chrome. Run with node runner.mjs.
// All credentials, photos, models and URLs must come from the isolated lab.
import {createRequire} from 'node:module';
import {isAbsolute} from 'node:path';
import {stat} from 'node:fs/promises';

// Keep Playwright's verbose request and protocol logs out of CI, even on failure.
for(const key of ['DEBUG','PWDEBUG','PLAYWRIGHT_DEBUG_LOG'])delete process.env[key];
let lab,browser,step='연습 서버 준비',passed=0,external=0,errors=0,guard=false;
const check=condition=>{if(!condition)throw Error('검증 실패')};
const completed=()=>console.log('통과',++passed,step);
const visible=(page,selector,text,timeout=20000)=>
  page.locator(selector).filter({hasText:text}).waitFor({state:'visible',timeout});
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const state=(page,seq,timeout)=>visible(page,'#teamState','운영진 · 명단 '+seq+'판',timeout);

function local(address){
  const u=new URL(address);
  check(u.protocol==='https:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)&&
    u.port&&!u.username&&!u.password&&!u.search&&!u.hash);
  return u;
}

async function visit(role){
  const url=local(lab[role]),staff=role==='staff';
  const context=await browser.newContext({
    locale:'ko-KR',ignoreHTTPSErrors:true,serviceWorkers:'block',acceptDownloads:!staff,
    viewport:staff?{width:390,height:844}:{width:1200,height:900}
  });
  await context.routeWebSocket('**/*',ws=>{external++;return ws.close()});
  await context.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==url.origin||u.username||u.password||req.redirectedFrom()){
      external++;return route.abort();
    }
    if(staff&&u.pathname==='/api/personal-drive'){
      errors++;return route.abort();
    }
    // Send a read-only administrator operation with the lab device's real
    // read credential. This independent request must be rejected by the server.
    // Never log the request, return its token or alter the actual roster read.
    if(staff&&!guard&&req.method()==='POST'&&u.pathname==='/api/team'){
      try{
        const body=req.postDataJSON();
        if(body?.op==='read'){
          check(typeof body.token==='string'&&body.token.length===64);
          const denied=await route.fetch({
            postData:{op:'list',token:body.token},maxRedirects:0,timeout:6000
          });
          try{
            const result=await denied.json();
            guard=[200,403].includes(denied.status())&&result?.ok===false&&
              result.code==='denied'&&!Object.hasOwn(result,'devices');
            check(guard);
          }finally{await denied.dispose()}
        }
      }catch{errors++}
    }
    return route.continue();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror',e=>{errors++;console.log('Page error',role,e.name, e.stack?.match(/[a-z-]+\.mjs:\d+:\d+/)?.[0])});
  page.on('response',r=>{if(r.status()>=400)console.log('HTTP',role,r.status(),new URL(r.url()).pathname.replace(/[^a-z.-]/g,'').slice(0,28))});
  if(!staff){
    await page.goto(url.origin+'/seed.html');
    await visible(page,'#result','ready',60000);
  }
  page.on('crash',()=>{errors++});
  const response=await page.goto(url.href,{waitUntil:'domcontentloaded'});
  check(response?.ok()&&new URL(page.url()).origin===url.origin);
  check(await page.locator('#simulate').count()===0);
  return page;
}

async function connect(owner,staff){
  if(!await owner.locator('#teamAdmin').evaluate(el=>el.open))
    await owner.locator('#teamAdmin > summary').click();
  await owner.fill('#alias','연습용 운영진 기기');
  const [download]=await Promise.all([
    owner.waitForEvent('download',{timeout:30000}),owner.click('#issue')
  ]);
  await visible(owner,'#deviceList','초대 대기');
  check(/^Yeomyeong_Invite_[a-f0-9]{6}\.json$/.test(download.suggestedFilename()));
  // Playwright's temporary download is deleted immediately after the upload.
  try{
    const file=await download.path();
    check(file&&(await stat(file)).size<=1024);
    await staff.setInputFiles('#invite',file);
    await staff.click('#redeem');
    await state(staff,2);
    const second=await visit('staff');
    await visible(second,'#teamState','최고관리자에게');
    await second.setInputFiles('#invite',file);
    await second.click('#redeem');
    await visible(second,'#teamState','권한이 없거나');
    check(await second.locator('#workspace').isHidden());
    await second.context().close();
  }finally{await download.delete()}
  await staff.locator('#workspace').waitFor({state:'visible'});
  await owner.click('#reloadDevices');
  await visible(owner,'#deviceList','사용 중 · 2판');
}

async function analyze(page,path,matched){
  // Clear the old result first so an earlier candidate cannot pass this check.
  if(await page.locator('#photo').isVisible()){
    await page.click('#reset');await button(page,'초기화').click();
    await page.locator('#photo').waitFor({state:'hidden'});
  }
  check(await page.locator('#faces button').count()===0);
  await page.setInputFiles('#library',path);
  await visible(page,'#status',/^얼굴 1명 · 이름 입력 [01]명|찾지 못했습니다|마치지 못했습니다|열 수 없습니다/,90000);
  const face=page.locator('#faces .entry');
  check(await face.count()===1&&await face.isVisible());
  const status=await page.locator('#status').innerText();
  const roster=(await page.locator('#out').innerText()).trim();
  if(matched){
    check(status==='얼굴 1명 · 이름 입력 1명');
    check(await face.locator('.name').innerText()==='가상회원가');
    check(await face.locator('.meta').innerText()==='인식 후보');
    check(roster==='가상회원가');
  }else{
    // A detector or model failure must never count as a correct non-match.
    check(status==='얼굴 1명 · 이름 입력 0명 · 확인 필요 1명');
    check(await face.locator('.unread').innerText()==='이름 확인');
    check(await face.locator('.name').count()===0&&!roster);
  }
}

async function remove(owner,sample){
  await owner.click('#manage');
  await owner.locator('#panel button').filter({hasText:sample?'가상회원가':'가상회원나'}).click();
  if(sample)await owner.locator('#panel .sampleRow button').click();
  else await button(owner,'회원 삭제').click();
  await visible(owner,'#title',sample?'얼굴 자료 삭제':'회원 삭제');
  await button(owner,'삭제').click();
  await visible(owner,'#title',sample?'가상회원가 회원':'회원 관리');
  await owner.click('#close');
  await visible(owner,'#deviceList',sample?'사용 중 · 4판':'사용 중 · 5판',30000);
  await visible(owner,'#syncStatus','동기화 완료');
  await visible(owner,'#badge',sample?'얼굴 등록 0명 · 회원 3명':'얼굴 등록 0명 · 회원 2명');
}

async function search(page,expected){
  await page.fill('#manual','가상회원');
  const chips=await page.locator('#quick button').allTextContents();
  check(chips.length===expected.length&&expected.every(name=>chips.includes('+ '+name)));
  await page.fill('#manual','');
}

async function run(){
  check(Number(process.versions.node.split('.')[0])>=24);
  const {startLab}=await import('./lab.mjs');
  lab=await startLab();
  check(local(lab.owner).origin!==local(lab.staff).origin);
  for(const path of [lab.ownerFile,lab.models,lab.photoA,lab.photoB,lab.photoC]){
    check(isAbsolute(path));const file=await stat(path);check(file.isFile()&&file.size>0);
  }
  check(new Set([lab.photoA,lab.photoB,lab.photoC]).size===3);
  completed();

  step='Google Chrome 전용 임시 프로필과 운영진 초기 잠금';
  const {chromium}=createRequire(import.meta.url)('playwright');
  browser=await chromium.launch({channel:'chrome',headless:true,args:[
    '--disable-background-networking','--disable-component-update','--disable-sync',
    '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE [::1]'
  ]});
  console.log('Chrome channel version',browser.version());
  const owner=await visit('owner'),staff=await visit('staff');
  await visible(staff,'#teamState','최고관리자에게');
  check(await owner.locator('#ownerArea').isHidden()&&await staff.locator('#workspace').isHidden());
  completed();

  step='최고관리자 인증과 가상 회원 3명 초기 동기화';
  await owner.setInputFiles('#ownerFile',lab.ownerFile);
  await owner.click('#ownerIn');
  await visible(owner,'#syncStatus','동기화 완료',90000);
  await visible(owner,'#badge','얼굴 등록 0명 · 회원 3명');
  check(lab.stats().writes===1&&lab.stats().reads>0);completed();
  step='최고관리자 화면에서 실제 예제 사진 A 한 명 검출 및 가상 표본 등록';
  await owner.setInputFiles('#library',lab.photoA);
  await visible(owner,'#status',/얼굴 1명 · 이름 입력 0명|찾지 못했습니다|마치지 못했습니다|열 수 없습니다/,90000);
  check(await owner.locator('#faces .entry').count()===1);
  await owner.locator('#faces .entry').click();
  await owner.locator('#panel input').first().fill('가상회원가');
  await button(owner,'얼굴 등록 · 보강').click();
  await owner.locator('#panel input[type=checkbox]').check();
  await button(owner,'확인하고 저장').click();
  await owner.locator('#sheet').waitFor({state:'hidden'});
  await owner.click('#reset');await button(owner,'초기화').click();
  await visible(owner,'#badge','얼굴 등록 1명 · 회원 3명');
  await visible(owner,'#syncStatus','동기화 완료');
  const initialWrites=lab.stats().writes;
  check(initialWrites===2);
  completed();

  step='일회용 초대로 운영진 2판 연결, 두 번째 기기의 초대 재사용 거부';
  await connect(owner,staff);completed();

  step='운영진 관리 기능 제외와 서버의 관리자 요청 거부';
  check(guard&&errors===0);
  check(await staff.locator('#manage,#backgroundEdit,#ownerFile,#issue,#pushTeam,#syncStatus').count()===0);
  completed();

  step='최고관리자가 내보낸 인식 전용 파일로 운영진 모델 설치';
  await staff.locator('#setupBar').waitFor({state:'visible'});
  const [models]=await Promise.all([owner.waitForEvent('download',{timeout:45000}),owner.click('#modelsOnly')]);
  try{
    check(models.suggestedFilename()==='Yeomyeong_Models.bin');
    const file=await models.path();
    check(file&&(await stat(file)).size===(await stat(lab.models)).size);
    await staff.setInputFiles('#models',file);
    await visible(staff,'#badge','얼굴 인식 1명 · 회원 3명',90000);
  }finally{await models.delete()}
  await staff.locator('#setupBar').waitFor({state:'hidden'});
  completed();

  step='등록 사진 A와 같은 인물의 사진 B에서 자동 후보 확인';
  await analyze(staff,lab.photoB,true);
  await staff.locator('#faces .entry').click();
  check(!/얼굴 등록|회원 삭제|보강/.test(await staff.locator('#panel').innerText()));
  await button(staff,'오늘 명단에 반영').click();
  check((await staff.locator('#out').innerText()).trim()==='가상회원가');
  completed();

  step='다른 인물 사진 C에서 얼굴 검출과 미일치 확인';
  await analyze(staff,lab.photoC,false);completed();

  step='표본 삭제 후 30초 주기 자동 확인으로 4판 수신과 이전 후보 제거';
  await staff.bringToFront();
  await analyze(staff,lab.photoB,true);
  const sampleStart=Date.now();await remove(owner,true);
  // Do not refresh, focus, reload or analyze on staff during this wait.
  await state(staff,4,42000);console.log('Automatic sample update, ms',Date.now()-sampleStart);
  check(await staff.locator('#faces .entry').count()===0);
  check(!(await staff.locator('#out').innerText()).trim());
  check(await staff.locator('#reanalyze').isVisible());
  check(lab.stats().writes===initialWrites+1);
  completed();

  step='표본 삭제 후 사진 B 미일치와 이름 검색 유지';
  await analyze(staff,lab.photoB,false);
  await search(staff,['가상회원가','가상회원나','가상회원다']);completed();

  step='회원 삭제 후 5판에서 삭제 회원만 검색 제외';
  const memberStart=Date.now();await remove(owner,false);
  await state(staff,5,42000);console.log('Automatic member removal, ms',Date.now()-memberStart);
  await search(staff,['가상회원가','가상회원다']);
  check(lab.stats().writes===initialWrites+2);
  completed();

  step='최고관리자가 신입을 추가하면 운영진 6판에 자동 반영';
  await owner.click('#manage');
  await owner.locator('#panel input').first().fill('가상회원라');
  const addStart=Date.now();
  await button(owner,'이름 추가').click();
  await visible(owner,'#panel .chips','가상회원라');
  await owner.click('#close');
  await visible(owner,'#deviceList','사용 중 · 6판',30000);
  await state(staff,6,42000);console.log('Automatic member addition, ms',Date.now()-addStart);
  await search(staff,['가상회원가','가상회원다','가상회원라']);
  check(lab.stats().writes===initialWrites+3);completed();

  step='운영진 네트워크 중단 시 잠금, 재연결 및 다시 열기 후 최신 6판 유지';
  await staff.context().setOffline(true);
  await visible(staff,'#teamState','인터넷 연결이 끊겨');
  check(await staff.locator('#workspace').isHidden());
  await staff.context().setOffline(false);
  await state(staff,6);await staff.reload();await state(staff,6);
  await search(staff,['가상회원가','가상회원다','가상회원라']);
  await analyze(staff,lab.photoB,false);completed();

  step='기기 권한 회수 후 자동 잠금과 재접속 거부';
  await staff.fill('#manual','가상회원다');await staff.click('#add');
  await visible(staff,'#out','가상회원다');
  owner.once('dialog',async dialog=>{
    if(dialog.type()==='confirm'&&dialog.message().includes('권한을 회수'))await dialog.accept();
    else{errors++;await dialog.dismiss()}
  });
  await button(owner,'권한 회수').click();await visible(owner,'#teamMsg','회수 완료');
  const revokeStart=Date.now();
  await visible(staff,'#teamState','권한이 없거나',42000);console.log('Automatic lock after revoke, ms',Date.now()-revokeStart);
  check(await staff.locator('#workspace').isHidden()&&await staff.locator('#access').isVisible());
  check(!/가상회원/.test(await staff.locator('body').textContent()));
  await staff.reload();await visible(staff,'#teamState','최고관리자에게');
  check(await staff.locator('#workspace').isHidden());
  completed();

  step='외부 요청, 브라우저 오류 및 카페 게시 없음';
  console.log('Browser errors',errors,'blocked external attempts',external,'cafe calls',lab.stats().posts,'mock Drive writes',lab.stats().writes);
  check(errors===0&&external===0&&lab.stats().posts===0&&lab.stats().writes===initialWrites+3);completed();
}

try{
  await run();
}catch(e){
  // Only constant status fields on test pages. No request bodies, raw errors or tokens.
  console.error('실패',step,e.name,e.stack?.match(/(?:runner|lab)\.mjs:\d+:\d+/g),{errors,external,guard},lab?.stats());
  for(const context of browser?.contexts()||[])for(const page of context.pages()){
    const status=await page.locator('#result,#ownerError,#status,#badge,#syncStatus,#teamState,#teamMsg,#title,.error,#toast').allTextContents().catch(()=>[]);
    console.log('상태',status.map(x=>x.replace(/[^가-힣0-9 ·…]/g,'').replace(/\d{5,}/g,'').slice(0,80)));
  }
  process.exitCode=1;
}finally{
  try{await browser?.close()}catch{console.error('Chrome 종료 실패');process.exitCode=1}
  try{await lab?.close()}catch{console.error('연습 서버 종료 실패');process.exitCode=1}
}
if(!process.exitCode)console.log('Chrome 검증',passed,'건 모두 통과');
