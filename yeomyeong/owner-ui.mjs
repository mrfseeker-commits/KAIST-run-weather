import {mountInbox} from './inbox-owner.mjs';
import {controller,ownerCredential,error} from './team-client.mjs';
import {deviceStore} from './device-store.mjs';

const $=id=>document.getElementById(id);
async function linkCheck(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('ym1:'+value));
  return Array.from(new Uint8Array(bytes,0,8),n=>n.toString(16).padStart(2,'0')).join('');
}
export function ownerUI({readVerified,boot,sync,commit,backup,comparePhoto}){
  let admin=null,busy=false,queued=false;
  const storage=deviceStore('owner');
  const status=(message,bad=false)=>{$('teamMsg').textContent=message;$('teamMsg').classList.toggle('issue',bad)};
  const timestamp=ms=>new Date(ms).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  async function showList(initial){
    const state=initial||await admin.list(),out=$('deviceList');
    if(issued&&!state.devices.some(d=>d.id===issued&&!d.active))forget();
    out.replaceChildren();$('deviceCount').textContent='기기 '+state.devices.length+'대 ›';
    if(!state.devices.length&&!state.expired?.length)out.textContent='아직 연결한 기기가 없습니다.';
    for(const device of state.devices){
      const row=document.createElement('div'),alias=document.createElement('div'),note=document.createElement('span');
      row.className='device';alias.textContent=device.label;
      note.textContent=device.id.slice(-6)+' · '+(device.active?'사용 중 · '+device.seq+'판':'초대 대기 · '+timestamp(device.expires)+'까지');
      alias.append(note);
      const revoke=document.createElement('button');revoke.className='small danger';revoke.textContent=device.active?'권한 회수':'초대 취소';
      revoke.onclick=()=>task(async()=>{
        if(!confirm(!device.active?device.label+' 초대를 취소할까요?':device.label+' 기기의 권한을 회수할까요? 앞으로 명단을 받거나 앱에서 게시할 수 없습니다.'))return;
        await admin.revoke(device.id,state.version);inbox.reset();await showList();
        status(!device.active?'초대 취소 완료':'회수 완료 · 서버 접근이 차단됐습니다. 이미 열린 화면은 다음 권한 확인 때 잠깁니다.');
      });
      row.append(alias,revoke);out.append(row);
    }
    for(const device of state.expired||[]){
      const row=document.createElement('div'),btn=document.createElement('button');
      row.className='device';row.textContent=device.label+' · 만료';
      btn.textContent='다시 발급';btn.className='small';
      btn.onclick=()=>task(()=>issue(device.label));row.append(btn);out.append(row);
    }
  }
  async function task(fn){
    if(busy||!admin)return;
    busy=true;const buttons=[...$('teamAdmin').querySelectorAll('button')];
    buttons.forEach(b=>b.disabled=true);
    try{await fn()}catch(e){
      status(e.code==='denied'?'최고관리자 권한을 확인하세요.':/[가-힣]/.test(e.message)?e.message:error('internal').message,true);
      if(e.code==='conflict')await showList().catch(()=>{});
    }finally{
      busy=false;buttons.forEach(b=>b.disabled=false);
      if(queued){queued=false;queueMicrotask(afterSync)}
    }
  }
  async function update(){
    const current=await admin.publish(readVerified);
    await showList();
    status(current.count?'운영진 '+current.count+'대 · 회원 '+current.members+'명 · '+(current.same?'변경 없음':'갱신 완료')+' · '+timestamp(Date.now()):'운영진 기기를 초대하면 명단을 자동으로 갱신합니다.');
  }
  function afterSync(){
    if(!admin)return;
    if(busy){queued=true;return}
    return task(update);
  }
  async function enter(text,persist){
    const account=controller(await ownerCredential(text));
    const initial=await account.list();
    if(persist)await storage.save({text});
    admin=account;
    try{
      await boot();await showList(initial);
      $('ownerGate').hidden=true;$('ownerArea').hidden=false;
    }catch(e){
      admin=null;$('ownerGate').hidden=false;$('ownerArea').hidden=true;throw e;
    }
  }
  async function start(){
    const btn=$('ownerIn');btn.disabled=true;
    try{
      const item=await storage.load();
      if(item)await enter(item.text,false);
    }catch{$('ownerError').textContent='저장된 관리자 권한 또는 서버 상태를 확인하세요.'}
    finally{btn.disabled=false}
    btn.onclick=async()=>{
      btn.disabled=true;
      try{
        const f=$('ownerFile').files?.[0];
        if(!f||f.size>1024)throw error('invalid');
        await enter(await f.text(),true);
      }catch{$('ownerError').textContent='최고관리자 파일과 서버 연결을 확인하세요.'}
      finally{$('ownerFile').value='';btn.disabled=false}
    };
  }
  const inbox=mountInbox({getAdmin:()=>admin,readVerified,commit,backup,comparePhoto,
    publish:update,run:task});
  $('pushTeam').onclick=()=>task(async()=>{status('동기화한 원본을 확인합니다.');await sync();queued=false;await update()});
  let issued='',timer;
  function forget(){
    clearTimeout(timer);issued='';$('inviteLink').value='';$('sharePanel').hidden=true;
  }
  window.addEventListener('pagehide',forget);
  $('copyLink').onclick=async()=>{
    if(!issued)return;
    try{await navigator.clipboard.writeText($('inviteLink').value);status('복사했습니다. 카톡 1:1 대화에 붙여넣으세요.')}
    catch{$('inviteLink').select();status('선택한 링크를 길게 눌러 복사하세요.')}
  };
  $('shareLink').hidden=!navigator.share;
  $('shareLink').onclick=async()=>{
    if(!issued)return;
    try{await navigator.share({title:'여명 운영진 초대',url:$('inviteLink').value})}
    catch(e){if(e.name!=='AbortError')status('링크 복사를 이용하세요.')}
  };
  async function issue(label){
    if(!label.trim())throw Error('기기 별칭을 먼저 입력하세요.');
    forget();status('원본과 연결 상태를 확인합니다.');
    await sync();queued=false;
    const file=await admin.invite(label,readVerified);
    const value=file.id+file.invite+file.key;
    const state=await admin.list(),pending=state.devices.find(d=>d.id===file.id&&!d.active);
    if(!pending)throw Error('초대 상태를 다시 확인하세요.');
    const url=new URL($('teamAdmin').querySelector('a.boardLink').href);
    url.hash='ym1='+value+await linkCheck(value);
    issued=file.id;$('inviteLink').value=url.href;
    $('sharePanel').hidden=false;$('alias').value='';
    timer=setTimeout(()=>{forget();task(showList)},Math.max(0,pending.expires-Date.now()));
    await showList(state);status('초대 링크 발급 완료 · '+timestamp(pending.expires)+'까지 한 기기에서 등록하세요.');
  }
  $('issue').onclick=()=>task(()=>issue($('alias').value));
  $('reloadDevices').onclick=()=>task(showList);
  async function clearSession(){forget();await storage.clear();inbox.reset();admin=null}
  $('signOutOwner').onclick=()=>task(async()=>{await clearSession();location.reload()});
  return {afterSync,start,clearSession};
}
