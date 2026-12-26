let invitation='',installing=null,starting=true,registering=false;
function takeLink(){
  const hash=location.hash;
  if(hash)history.replaceState(null,'',location.pathname);
  return hash;
}
let firstLink=takeLink();
const joinText=text=>{$('joinInfo').textContent=text};
const embedded=/KAKAOTALK|; wv\)|FBAN|Instagram/i.test(navigator.userAgent);
function clearInvite(){
  invitation='';$('redeem').hidden=$('openChrome').hidden=$('handoff').hidden=$('manualLink').hidden=true;
  $('manualLink').value='';
}
async function acceptLink(hash){
  if(session.isActive()||registering)return;
  clearInvite();
  if(!hash){joinText('카톡으로 받은 초대 링크를 이 브라우저에서 열어 주세요.');return}
  const value=hash.slice(5,165);
  if(!/^#ym1=[a-f0-9]{176}$/.test(hash)||hash.slice(165)!==await linkCheck(value)){
    joinText('링크가 손상되었습니다. 카톡에서 전체 주소를 다시 복사하세요.');return;
  }
  invitation=hash;
  if(embedded){
    joinText('카톡 안에서는 등록하지 않습니다. 링크를 복사해 Chrome이나 Safari 주소창에 붙여넣으세요.');
    $('openChrome').hidden=!/Android/i.test(navigator.userAgent);
    $('handoff').hidden=false;
  }else{
    joinText('등록하면 최신 명단을 받고 얼굴 인식 모델(약 50 MB)을 자동 설치합니다. Wi-Fi 사용을 권장합니다.');
    $('redeem').hidden=false;
  }
}
window.addEventListener('hashchange',()=>{const hash=takeLink();if(starting)firstLink=hash;else acceptLink(hash)});
window.addEventListener('pagehide',clearInvite);
$('openChrome').onclick=event=>{
  if(!event.isTrusted||!embedded||!invitation||!/Android/i.test(navigator.userAgent))return;
  joinText('Chrome이 열리지 않으면 링크를 복사해 Chrome 주소창에 붙여넣으세요.');
  location.href='intent://'+location.host+location.pathname+invitation+'#Intent;scheme=https;package=com.android.chrome;end';
};
$('handoff').onclick=async()=>{
  const link=location.origin+location.pathname+invitation;
  try{await navigator.clipboard.writeText(link);joinText('복사했습니다. Chrome 또는 Safari 주소창에 붙여넣으세요.')}
  catch{const input=$('manualLink');input.value=link;input.hidden=false;input.select();joinText('주소 전체를 복사해 Chrome이나 Safari에서 여세요.')}
};
$('redeem').onclick=async event=>{
  if(!event.isTrusted||!invitation||embedded||starting||registering||session.isActive())return;
  const hash=invitation;
  registering=true;$('redeem').disabled=true;
  joinText('기기를 등록하고 최신 명단을 확인합니다.');
  try{
    const run=async()=>session.redeem(JSON.stringify({type:'ym-staff-v1',id:hash.slice(5,37),invite:hash.slice(37,101),key:hash.slice(101,165)}));
    if(navigator.locks)await navigator.locks.request('ym-staff-registration',run);
    else await run();
    clearInvite();
  }catch(e){
    if(e.code==='denied')clearInvite();
    $('teamState').textContent=e.code?e.message:'등록을 완료하지 못했습니다.';
    joinText(e.code==='denied'?'사용했거나 취소·만료된 링크입니다. 새 초대를 요청하세요.':'인터넷 연결과 저장 공간을 확인하고 다시 시도하세요.');
  }finally{registering=false;$('redeem').disabled=false}
};
async function prepareRecognition(){
  if(installing||!session.isActive())return;
  const job=installing=new AbortController(),progress=$('installProgress');
  const valid=()=>installing===job&&session.isActive();
  const timer=setTimeout(()=>job.abort(),180000);
  $('retryModel').hidden=true;clearInvite();
  try{
    joinText('저장된 모델을 확인합니다.');
    if(!ready&&!await P.loadAssets().catch(()=>null)){
      if(!valid())return;
      progress.hidden=false;progress.value=0;
      joinText('얼굴 인식 모델을 받습니다.');
      const res=await fetch(P.modelPath,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:job.signal});
      if(!res.ok||!res.body)throw Error();
      const reader=res.body.getReader(),parts=[];
      let size=0;
      while(true){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.length;
        if(size>P.modelSize){await reader.cancel();throw Error()}
        parts.push(value);progress.value=Math.floor(100*size/P.modelSize);
        joinText('모델 다운로드 '+progress.value+'%');
      }
      if(!valid())return;
      joinText('얼굴 인식 모델의 무결성을 확인합니다.');
      await P.importModels(new Blob(parts));
    }
    if(!valid())return;
    ready=true;render();$('workspace').hidden=false;$('access').hidden=true;
  }catch{
    if(valid()){
      joinText('모델 설치 실패 · 연결과 저장 공간을 확인하세요. 기기 등록은 유지됩니다.');
      $('retryModel').hidden=false;
    }
  }finally{
    clearTimeout(timer);
    if(installing===job){installing=null;progress.hidden=true}
  }
}
$('retryModel').onclick=prepareRecognition;
