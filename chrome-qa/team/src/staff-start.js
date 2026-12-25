let generation=0,lastSeq=0;
const session=openStaff({
  onRoster(g,seq){
    const changed=lastSeq&&lastSeq!==seq;
    if(changed){
      ++generation;
      invalidateReview();
      // Preserve the text and selected photo. Never use obsolete candidates.
      faces=[];extras=[];manual.value='';
      $('status').textContent='명단이 갱신됐습니다. 사진과 참석자를 다시 확인하세요.';
      $('reanalyze').hidden=!selected||!ready;
    }
    gallery=g;lastSeq=seq;
    $('workspace').hidden=false;$('access').hidden=true;$('leaveTeam').hidden=false;
    render();
  },
  onLock(message){
    ++generation;lastSeq=0;
    $('workspace').hidden=true;$('access').hidden=false;
    invalidateReview();signing?.abort();disconnect();
    gallery=emptyRoster();
    clearToday();story.value='';training.value='';editedTitle=false;
    $('invite').value='';$('reanalyze').hidden=true;
    $('toast').hidden=true;
    render();$('teamState').textContent=message;
  },
  onStatus(message){$('teamState').textContent=message}
});
function invalidateReview(){
  if(sheet.open)sheet.close();
  panel.replaceChildren();
}
async function verifyNow(){
  const at=generation;
  if(!session.isActive()||!await session.refresh(true))return false;
  return generation===at&&session.isActive();
}
$('redeem').onclick=async()=>{
  const file=$('invite').files?.[0];
  if(!file||file.size>1024){$('teamState').textContent='운영진 초대 파일을 확인하세요.';return}
  $('redeem').disabled=true;
  try{await session.redeem(await file.text())}
  catch(e){$('teamState').textContent=e.code?e.message:'초대 파일을 확인하세요.'}
  finally{$('redeem').disabled=false;$('invite').value=''}
};
$('refreshTeam').onclick=()=>session.refresh(true);
$('leaveTeam').onclick=()=>confirmChange('이 기기 연결 해제','이 기기의 접속 정보를 지웁니다. 다시 연결하려면 새 초대가 필요합니다.',async()=>{
  await session.disconnect();$('leaveTeam').hidden=true;
},'연결 해제');
$('setup').onclick=()=>$('models').click();
$('models').onchange=async()=>{
  if(!session.isActive())return;
  const file=$('models').files[0];$('models').value='';if(!file)return;
  try{
    await P.importModels(file);ready=await P.hasAssets();render();
    if(selected&&session.isActive())await analyze();
  }catch{notice('인식 전용 파일을 확인하세요. 회원 등록 파일은 사용할 수 없습니다.')}
};
$('reanalyze').onclick=()=>analyze();
async function start(){
  try{ready=await P.hasAssets()}catch{ready=false}
  loading=false;render();await session.start();
}
