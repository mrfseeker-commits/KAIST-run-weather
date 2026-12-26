// Disposable Chrome profiles ONLY. Caller must enforce the test credential,
// isolated team service and in-memory Drive boundary before opening either page.
import {stat} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
const check=(ok,why)=>{if(!ok)throw Error(why)};
const see=(p,s,text,timeout=35000)=>p.locator(s).filter({hasText:text}).waitFor({state:'visible',timeout});
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const hide=(p,s)=>p.locator(s).waitFor({state:'hidden',timeout:30000});
const same=(a,b)=>a.length===b.length&&b.every(n=>a.includes(n));
const names=['가상회원가','가상회원나','가상회원다','가상회원라'];
const alias='격리 검증 기기';
async function open(p,id){
  if(!await p.locator(id).evaluate(el=>el.open))await p.click(id+' > summary');
}
async function clear(p){
  if(await p.locator('#photo').isVisible()){
    await p.click('#reset');await button(p,'초기화').click();await hide(p,'#photo');
  }
  check(await p.locator('#faces .entry').count()===0,'previous result still visible');
}
async function recognize(p,file,count,expected){
  await clear(p);
  await p.setInputFiles('#library',file);
  await see(p,'#status','얼굴 '+count+'명 · 이름 입력 '+expected.length+'명',90000);
  check(await p.locator('#faces .entry').count()===count,'face count');
  check(same(await p.locator('#faces .name').allTextContents(),expected),'face labels');
  check(await p.locator('#faces .unread').count()===count-expected.length,'unmatched face count');
}
async function propose(p,name){
  await p.locator('#faces .entry').click();
  await p.locator('#panel input[type=text]').first().fill(name);
  check(!await p.locator('#proposalConsent').isChecked(),'consent must be opt-in');
  await p.check('#proposalConsent');await p.locator('#panel canvas[aria-label]').waitFor({state:'visible'});
  await button(p,'오늘 명단에 반영').click();await hide(p,'#sheet');
  await see(p,'#toast','개선 요청을 보냈습니다',12000);
}
export async function runFlow({owner:o,staff:s,lab,isolated}){
  check(isolated===true&&o.context()!==s.context()&&new URL(o.url()).origin!==new URL(s.url()).origin,'test isolation required');
  const stats={},writes=()=>lab.stats().writes;
  const start=step=>console.log('STEP',step),pass=(step,n)=>console.log('PASS',step,n??'');
  const version=n=>see(s,'#teamState','운영진 · 명단 '+n+'판',60000);
  const sync=async n=>{
    const end=Date.now()+35000;
    while(writes()<n&&Date.now()<end)await wait(100);
    await see(o,'#syncStatus','동기화 완료');
    check(writes()===n,'unexpected mock Drive writes');
  };
  start('isolated roster');
  await see(o,'#syncStatus','동기화 완료',90000);await see(o,'#badge','얼굴 등록 0명 · 회원 3명');
  await see(s,'#teamState','최고관리자에게');await open(o,'#teamAdmin');
  await see(o,'#deviceList','아직 연결한 기기가 없습니다.');
  await o.click('#manage');
  const chips=await o.locator('#panel .chips button').allTextContents();
  check(chips.length===3&&names.slice(0,3).every(n=>chips.some(c=>c.includes(n))),'expected synthetic members only');
  await o.click('#close');
  const initial=writes();check(Number.isInteger(initial),'mock writes counter');
  start('enroll A');await recognize(o,lab.photoA,1,[]);
  await o.locator('#faces .entry').click();await o.locator('#panel input').first().fill(names[0]);
  await button(o,'얼굴 등록 · 보강').click();await o.locator('#panel input[type=checkbox]').check();
  await button(o,'확인하고 저장').click();await hide(o,'#sheet');await clear(o);
  await see(o,'#badge','얼굴 등록 1명 · 회원 3명');await sync(initial+1);pass('enrollment A');
  start('invite and redeem');
  await o.fill('#alias',alias);
  const [invite]=await Promise.all([o.waitForEvent('download',{timeout:70000}),o.click('#issue')]);
  try{
    check(/^Yeomyeong_Invite_[a-f0-9]{6}\.json$/.test(invite.suggestedFilename()),'unexpected download');
    await see(o,'#deviceList','초대 대기');
    await s.setInputFiles('#invite',await invite.path());await s.click('#redeem');await version(2);
  }finally{await invite.delete()}
  await o.click('#reloadDevices');await see(o,'#deviceList','사용 중 · 2판');
  check(await s.locator('#manage,#issue,#ownerFile,#reviewInbox,#confirmBatch,#syncStatus').count()===0,'owner controls exposed');
  pass('invitation, redemption and staff permissions');
  start('transfer models only');
  const [models]=await Promise.all([o.waitForEvent('download',{timeout:65000}),o.click('#modelsOnly')]);
  try{
    const file=await models.path();
    check(models.suggestedFilename()==='Yeomyeong_Models.bin'&&(await stat(file)).size===(await stat(lab.models)).size,'model export');
    await s.setInputFiles('#models',file);await see(s,'#badge','얼굴 인식 1명 · 회원 3명',90000);
  }finally{await models.delete()}
  pass('staff model installation');
  start('add member, no staff refresh');await s.bringToFront();
  await o.click('#manage');await o.locator('#panel input').first().fill(names[3]);
  let t=Date.now();await button(o,'이름 추가').click();await see(o,'#panel .chips',names[3]);await o.click('#close');
  await see(o,'#deviceList','사용 중 · 4판');await version(4);stats.addMs=Date.now()-t;
  await sync(initial+2);await s.fill('#manual','가상회원');
  check(same(await s.locator('#quick button').allTextContents(),names.map(n=>'+ '+n)),'updated four-name roster');
  await s.fill('#manual','');pass('automatic roster 2 to 4, ms',stats.addMs);
  start('holdout D before approval');await recognize(s,lab.photoD,2,[names[0]]);
  await open(o,'#reviewInbox');await see(o,'#requestCount','미처리 0건');
  const before=writes();check(before===initial+2,'unexpected initial sync');
  for(const [i,file] of [lab.photoB,lab.photoC].entries()){
    await recognize(s,file,1,i?[]:[names[0]]);await propose(s,names[i]);
    await o.click('#loadInbox');await see(o,'#requestCount','미처리 '+(i+1)+'건');
    await o.locator('#loadInbox:enabled').waitFor();pass(i?'unmatched C submitted':'matched B submitted');
  }
  check(await o.locator('.reviewCandidate img').count()===2,'proposal thumbnails');
  await see(o,'#proposals','다른 모습');await see(o,'#proposals','미인식');
  await see(o,'#badge','얼굴 등록 1명 · 회원 4명');await recognize(s,lab.photoD,2,[names[0]]);
  start('approval preview');
  await o.check('#chooseValid');await see(o,'#pickedCount','2건 선택');await o.click('#previewBatch');
  await see(o,'#reviewTitle','승인 전 확인 · 2건');
  await see(o,'#reviewNames',names[0]+' · 표본 1건 → 2건');await see(o,'#reviewNames',names[1]+' · 표본 0건 → 1건');
  await o.setInputFiles('#compareFile',lab.photoD);
  await see(o,'#compareResults','가상회원가 → 가상회원가',90000);await see(o,'#compareResults','미인식 → 가상회원나');
  check(await o.locator('#confirmBatch').isDisabled()&&writes()===before,'premature approval');
  pass('unchanged mock Drive and holdout D prediction 1 to 2');
  start('batch approve');
  await o.check('#approvalConfirm');t=Date.now();await o.click('#confirmBatch');
  await see(o,'#inboxMessage','승인 완료 · 표본 2건 추가',95000);await see(o,'#requestCount','미처리 0건');
  await see(o,'#badge','얼굴 등록 2명 · 회원 4명');
  check(await o.locator('#decisions p').filter({hasText:'승인'}).count()===2,'decision receipts');
  stats.approvalWrites=writes()-before;check(stats.approvalWrites===1,'approval write count');
  await o.click('#saveBefore');await see(o,'#title','일괄 승인 전 백업');await see(o,'#panel','4명');await o.click('#close');
  pass('two approvals, one mock write, backup and receipts');
  await version(5);stats.approveMs=Date.now()-t;
  check(await s.locator('#faces .entry').count()===0&&await s.locator('#reanalyze').isVisible(),'stale candidates before reanalysis');
  await clear(s);await see(s,'#badge','얼굴 인식 2명 · 회원 4명');
  await recognize(s,lab.photoD,2,names.slice(0,2));pass('automatic approval update 4 to 5 and D matches both, ms',stats.approveMs);
  start('revoke only test device');
  const device=o.locator('#deviceList .device').filter({hasText:alias});
  check(await device.count()===1,'unexpected test device');
  o.once('dialog',async d=>d.type()==='confirm'&&d.message().includes(alias+' 기기의 권한을 회수')?d.accept():d.dismiss());
  t=Date.now();await device.getByRole('button',{name:'권한 회수',exact:true}).click();
  await see(o,'#teamMsg','회수 완료');await see(o,'#deviceList','아직 연결한 기기가 없습니다.');
  await see(s,'#teamState','권한이 없거나',60000);stats.lockMs=Date.now()-t;
  check(await s.locator('#workspace').isHidden()&&await s.locator('#access').isVisible()&&!/가상회원/.test(await s.locator('body').textContent()),'staff lock and erase');
  check(writes()===before+1,'unexpected extra mock writes');pass('automatic lock after revocation, ms',stats.lockMs);
  return stats;
}
