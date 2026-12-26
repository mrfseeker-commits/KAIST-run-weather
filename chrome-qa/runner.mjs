// Node.js 24 + Playwright + locally installed Google Chrome. Run with node runner.mjs.
// All credentials, photos, models and URLs must come from the isolated lab.
import {createRequire} from 'node:module';
import {isAbsolute} from 'node:path';
import {stat} from 'node:fs/promises';

// Keep Playwright's verbose request and protocol logs out of CI, even on failure.
for(const key of ['DEBUG','PWDEBUG','PLAYWRIGHT_DEBUG_LOG'])delete process.env[key];
let proposals=0,inboxGuard=false,dropFirst=false,retryId='',retried=false;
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
    if(staff&&req.method()==='POST'&&u.pathname==='/api/team'){
      const b=req.postDataJSON();
      if(b.op==='propose'){
        if(dropFirst){
          dropFirst=false;retryId=b.rid;
          const stored=await route.fetch({maxRedirects:0,timeout:6000});
          try{
            if((await stored.json()).ok!==true)errors++;
          }finally{await stored.dispose()}
          return route.fulfill({status:200,contentType:'application/json',body:''});
        }
        if(retryId){retried=retryId===b.rid;retryId=''}
        proposals++;
        if(Object.keys(b).sort().join()!=='box,id,op,rid,seq,token'||!/^[A-Za-z0-9+/=]{40,100000}$/.test(b.box)){
          errors++;return route.abort();
        }
      }
      if(!inboxGuard&&b.op==='read'){
        for(const op of ['inbox','review','finish']){
          const denied=await route.fetch({postData:{op,token:b.token},maxRedirects:0,timeout:6000});
          const data=await denied.json();
          if(data.code!=='denied'||data.ok!==false||data.items)errors++;
          await denied.dispose();
        }
        inboxGuard=errors===0;
      }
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

async function inboxFlow(owner,staff,initialWrites){
  const clickFace=async(position,name)=>{
    await staff.locator('#faces .entry').nth(position).click();
    await staff.locator('#panel input[type=text]').first().fill(name);
    await staff.locator('#proposalConsent').check();
    await staff.locator('#panel canvas[aria-label]').waitFor({state:'visible',timeout:5000});
    await button(staff,'오늘 명단에 반영').click();
    await staff.locator('#sheet').waitFor({state:'hidden',timeout:8000});
    await visible(staff,'#toast','개선 요청을 보냈습니다');
  };
  const group=async expected=>{
    if(await staff.locator('#photo').isVisible()){
      await staff.click('#reset');await button(staff,'초기화').click();
      await staff.locator('#photo').waitFor({state:'hidden'});
    }
    await staff.setInputFiles('#library',lab.photoD);
    await visible(staff,'#status','얼굴 2명',55000);
    check(await staff.locator('#faces .entry').count()===2);
    const names=await staff.locator('#faces .name').allTextContents();
    check(JSON.stringify(names)===JSON.stringify(expected));
  };
  const reload=async n=>{
    await owner.click('#loadInbox');
    await visible(owner,'#requestCount','미처리 '+n+'건');
    await owner.locator('#loadInbox:enabled').waitFor();
  };
  const pick=name=>owner.locator('.reviewGroup').filter({hasText:name}).locator('input[type=checkbox]').first();
  const preview=async n=>{
    await owner.click('#previewBatch');
    await visible(owner,'#reviewTitle',n+'건');
    check(await owner.locator('#confirmBatch').isDisabled());
  };
  const approve=async n=>{
    await owner.check('#approvalConfirm');await owner.click('#confirmBatch');
    await visible(owner,'#inboxMessage','승인 완료 · 표본 '+n+'건 추가');
  };
  step='운영진의 요청함·승인 접근 차단, 동의 없는 출석은 접수 0건';
  check(proposals===0&&inboxGuard&&errors===0&&await staff.locator('#reviewInbox,#confirmBatch').count()===0);
  await owner.click('#reviewInbox > summary');
  await visible(owner,'#requestCount','미처리 0건');
  check(await owner.locator('.reviewCandidate').count()===0);completed();

  step='별도 단체사진 D에서 등록된 첫 번째 인물만 추천';
  await group(['가상회원가']);completed();
  step='접수 응답 유실 시 같은 요청 번호로 한 번만 재시도';
  dropFirst=true;
  await analyze(staff,lab.photoB,true);await clickFace(0,'가상회원가');
  check(retried&&proposals===1);await reload(1);completed();
  step='표본 B와 미인식 C 접수, 원본 변화 및 평문 노출 없음';
  await analyze(staff,lab.photoC,false);await clickFace(0,'가상회원나');
  check(proposals===2&&errors===0&&lab.stats().writes===initialWrites);
  await reload(2);await visible(owner,'#proposals','다른 모습');await visible(owner,'#proposals','미인식');
  check(await owner.locator('.reviewCandidate img').count()===2);
  await visible(owner,'#badge','얼굴 등록 1명 · 회원 3명');
  await group(['가상회원가']);completed();

  step='신규 회원 제안 분리, 보류 후에도 원본과 인식 결과 유지';
  await analyze(staff,lab.photoE,false);await clickFace(0,'가상회원라');
  await reload(3);await visible(owner,'#newMode','신규 회원 1');
  check(await owner.locator('.reviewCandidate').count()===2);
  await pick('가상회원나').check();await owner.click('#holdBatch');
  await visible(owner,'#inboxMessage','1건 보류 완료');
  await visible(owner,'#proposals','미인식 · 보류');
  await owner.check('#chooseValid');await visible(owner,'#pickedCount','1건 선택');
  check(lab.stats().writes===initialWrites);completed();

  step='승인 전 사진 D 비교, 첫 인물 유지·두 번째 인물 미인식에서 추천으로 변동';
  await pick('가상회원나').check();await preview(2);
  await visible(owner,'#reviewNames','가상회원가 · 표본 1건 → 2건');
  await visible(owner,'#reviewNames','가상회원나 · 표본 0건 → 1건');
  await owner.setInputFiles('#compareFile',lab.photoD);
  await visible(owner,'#compareResults','가상회원가 → 가상회원가',90000);
  await visible(owner,'#compareResults','미인식 → 가상회원나');
  check(lab.stats().writes===initialWrites&&await owner.locator('#confirmBatch').isDisabled());completed();

  step='두 회원 일괄 승인, 검증된 사전 백업, 모의 Drive 1회 저장 및 승인 이력';
  lab.loseNextWriteReply();
  const start=Date.now();await approve(2);
  await visible(owner,'#requestCount','미처리 1건');
  await visible(owner,'#badge','얼굴 등록 2명 · 회원 3명');
  check(await owner.locator('#decisions p').filter({hasText:'승인'}).count()===2);
  check(lab.stats().writes===initialWrites+1);completed();
  step='저장 응답이 사라져도 다시 읽어 반영 확인, 중복 쓰기 없음';
  check(lab.stats().drops===1);
  await owner.click('#saveBefore');await visible(owner,'#title','일괄 승인 전 백업');
  await visible(owner,'#panel','3명');await owner.click('#close');completed();

  step='운영진 자동 반영 뒤 단체사진 D에서 두 명 추천, 신규 회원은 미인식 유지';
  await state(staff,4,45000);console.log('Approved roster automatic update, ms',Date.now()-start);
  await group(['가상회원가','가상회원나']);await analyze(staff,lab.photoE,false);completed();

  step='같은 사진을 다시 선택하면 중복 접수 차단';
  await group(['가상회원가','가상회원나']);
  await staff.click('#reset');await button(staff,'초기화').click();
  await staff.setInputFiles('#library',lab.photoC);await visible(staff,'#status','얼굴 1명 · 이름 입력 1명',50000);
  await staff.locator('#faces .entry').click();await staff.check('#proposalConsent');
  await visible(staff,'#panel','이미 등록된 표본과 거의 같습니다');
  await button(staff,'오늘 명단에 반영').click();
  await visible(staff,'#panel .error','이미 등록된 표본과 거의 같습니다');
  await staff.click('#close');check(proposals===3);completed();

  step='신규 제안 반려, 회원 추가 없이 해당 사진 폐기';
  await owner.click('#newMode');await pick('가상회원라').check();
  owner.once('dialog',async d=>{if(d.type()==='confirm'&&d.message().includes('반려'))await d.accept();else{errors++;await d.dismiss()}});
  await owner.click('#rejectBatch');await visible(owner,'#inboxMessage','1건 반려 완료');
  check(await owner.locator('.reviewCandidate img').count()===0&&lab.stats().writes===initialWrites+1);
  await visible(owner,'#requestCount','미처리 0건');completed();

  step='신규 회원을 다시 제안한 뒤 별도 심사로만 추가';
  await analyze(staff,lab.photoE,false);await clickFace(0,'가상회원라');
  await reload(1);await pick('가상회원라').check();await preview(1);
  await visible(owner,'#confirmText','신규 가입과 실명');await approve(1);
  await visible(owner,'#badge','얼굴 등록 3명 · 회원 4명');
  check(lab.stats().writes===initialWrites+2);
  await staff.click('#refreshTeam');await state(staff,5);
  await search(staff,['가상회원가','가상회원나','가상회원다','가상회원라']);
  completed();

  step='대기 중 표본 삭제 시 옛 요청 승인 불가, 삭제한 표본 재등록 방지';
  await group(['가상회원가','가상회원나']);await clickFace(0,'가상회원가');
  await reload(1);await owner.click('#memberMode');
  await pick('가상회원가').check();await preview(1);
  await owner.click('#manage');await owner.locator('#panel .chips button').filter({hasText:'가상회원가'}).click();
  await owner.locator('#panel .sampleRow button').last().click();await button(owner,'삭제').click();
  await visible(owner,'#panel','얼굴 등록 1건');await owner.click('#close');
  await visible(owner,'#deviceList','사용 중 · 6판');
  await owner.check('#approvalConfirm');await owner.click('#confirmBatch');
  await visible(owner,'#inboxMessage','변경');await reload(1);
  await visible(owner,'#proposals','이전 요청을 반려');
  await pick('가상회원가').check();check(await owner.locator('#previewBatch').isDisabled());
  check(lab.stats().writes===initialWrites+3);completed();

  step='대기 중 회원 삭제 후 재접속해도 승인·복원 차단';
  await owner.click('#manage');await owner.locator('#panel .chips button').filter({hasText:'가상회원가'}).click();
  await button(owner,'회원 삭제').click();await button(owner,'삭제').click();
  await visible(owner,'#title','회원 관리');await owner.click('#close');
  await visible(owner,'#deviceList','사용 중 · 7판');
  await owner.reload();await visible(owner,'#syncStatus','동기화 완료');
  await owner.click('#reviewInbox > summary');await visible(owner,'#requestCount','미처리 1건');
  await visible(owner,'#proposals','이전 요청을 반려');
  await pick('가상회원가').check();check(await owner.locator('#previewBatch').isDisabled());
  await staff.reload();await state(staff,7);await group(['가상회원나']);
  check(lab.stats().writes===initialWrites+4);completed();

  step='권한 회수 시 남은 검토 자료 폐기, 실제 게시 및 외부 요청 없음';
  await owner.click('#teamAdmin > summary');
  owner.once('dialog',async d=>{if(d.type()==='confirm'&&d.message().includes('권한을 회수'))await d.accept();else{errors++;await d.dismiss()}});
  await button(owner,'권한 회수').click();await visible(owner,'#teamMsg','회수 완료');
  await reload(0);check(await owner.locator('.reviewCandidate img').count()===0);
  await visible(owner,'#reviewZone','검토할 요청이 없습니다');
  check((await owner.locator('#decisions').textContent()).includes('권한 회수로 폐기'));
  console.log('Inbox audit', {proposals,errors,external,posts:lab.stats().posts,writes:lab.stats().writes});
  check(errors===0&&external===0&&lab.stats().posts===0&&proposals===5&&lab.stats().writes===initialWrites+4);completed();
  step='시험용 관리자 기기 초기화 후 관리자 자동 재접속 차단';
  check(new URL(owner.url()).hostname==='127.0.0.1');
  await owner.click('#manage');await button(owner,'이 기기의 자료 삭제').click();
  await visible(owner,'#title','기기 자료 삭제');
  await Promise.all([owner.waitForEvent('domcontentloaded'),button(owner,'삭제').click()]);
  await owner.locator('#ownerGate').waitFor({state:'visible'});
  await owner.locator('#ownerIn:enabled').waitFor({state:'visible'});
  check(await owner.locator('#ownerArea').isHidden()&&lab.stats().writes===initialWrites+4);
  check(!external&&!errors&&!lab.stats().posts);completed();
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

  if(process.argv.includes('--inbox'))return inboxFlow(owner,staff,initialWrites);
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
    const status=await page.locator('#result,#ownerError,#status,#badge,#syncStatus,#teamState,#teamMsg,#title,.error,#toast,#inboxMessage,#requestCount,#reviewTitle,#compareResults,#panel [role=status]').allTextContents().catch(()=>[]);
    console.log('상태',status.map(x=>x.replace(/[^가-힣0-9 ·…]/g,'').replace(/\d{5,}/g,'').slice(0,80)));
  }
  process.exitCode=1;
}finally{
  try{await browser?.close()}catch{console.error('Chrome 종료 실패');process.exitCode=1}
  try{await lab?.close()}catch{console.error('연습 서버 종료 실패');process.exitCode=1}
}
if(!process.exitCode)console.log('Chrome 검증',passed,'건 모두 통과');
