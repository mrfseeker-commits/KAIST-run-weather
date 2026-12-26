import {randomHex,asGallery,openBox} from './team-codec.mjs';
import {sealProposal} from './inbox-codec.mjs';
import {parse,request,hex,ensure,error} from './team-transport.mjs';
import {deviceStore} from './device-store.mjs';
export function openStaff({onRoster,onLock,onStatus,send=request,store=deviceStore('staff'),
    clock=Date.now,events=globalThis,doc=globalThis.document}){
  let credential=null,live=false,deadline=0,epoch=0,refreshing=null,watch,expiry,stopped=false;
  const channel=events.window&&events.BroadcastChannel?new events.BroadcastChannel('ym-staff-status'):null;
  const isActive=()=>live&&clock()<deadline;
  const lock=message=>{
    live=false;deadline=0;clearTimeout(expiry);
    onLock(message);onStatus(message);
  };
  async function refresh(fresh=false){
    if(!credential||stopped)return false;
    if(refreshing){
      if(!fresh)return refreshing;
      await refreshing;
      if(!credential||stopped)return false;
      if(refreshing)return refreshing;
    }
    const current=credential,ticket=epoch;
    const valid=()=>ticket===epoch&&credential===current&&!stopped;
    const running=(async()=>{
      const {id,token,key,seq,tag}=current;
      try{
        const result=await send({op:'read',id,token,known:isActive()?seq:0});
        if(!valid())return false;
        ensure(result.id===id&&Number.isSafeInteger(result.seq)&&result.seq>0&&result.seq>=seq&&hex(result.tag));
        if(result.seq===seq)ensure(result.tag===tag);
        let gallery;
        if(result.unchanged)ensure(isActive()&&seq===result.seq);
        else{
          gallery=asGallery(await openBox(key,id,result.seq,result.tag,result.box));
          if(!valid())return false;
          if(result.seq>seq){
            await store.save({...current,seq:result.seq,tag:result.tag});
            if(!valid())return false;
            current.seq=result.seq;current.tag=result.tag;
          }
        }
        live=true;deadline=clock()+45000;
        clearTimeout(expiry);expiry=setTimeout(()=>lock('명단 확인 시간이 지났습니다. 다시 연결합니다.'),45000);
        if(gallery)onRoster(gallery,result.seq);
        onStatus('운영진 · 명단 '+result.seq+'판 · '+new Date(clock()).toLocaleTimeString('ko-KR')+' 확인');
        return true;
      }catch(e){
        if(!valid())return false;
        const denied=e.code==='denied';
        lock(denied?error('denied').message:'최신 명단을 확인하지 못해 잠갔습니다. 연결 후 다시 확인하세요.');
        if(denied){
          ++epoch;credential=null;
          await store.clear().catch(()=>{});channel?.postMessage('locked');
        }
        return false;
      }
    })();
    refreshing=running;
    try{return await running}finally{if(refreshing===running)refreshing=null}
  }
  async function redeem(text){
    ensure(!credential&&!stopped,'conflict');
    ensure(!await store.load(),"conflict");
    const {type,id,invite,key}=parse(text,['type','id','invite','key']);
    ensure(type==='ym-staff-v1'&&hex(id,32)&&hex(invite)&&hex(key)&&invite!==key);
    const token=randomHex(),ticket=++epoch;
    const next={id,key,token,seq:0,tag:''};
    // Save only the replacement credential before consuming the invitation.
    try{await store.save(next)}catch{throw error('storage')}
    ensure(epoch===ticket,'changed');
    try{await send({op:'redeem',id,token:invite,newToken:token})}
    catch(e){
      ensure(epoch===ticket,'changed');
      if(e.code==='denied'||e.code==='invalid'){await store.clear();throw e}
      credential=next;
      if(await refresh())return;
      throw error('pending');
    }
    ensure(epoch===ticket,'changed');
    credential=next;
    ensure(await refresh(),'pending');
  }
  function interrupt(message){++epoch;refreshing=null;lock(message)}
  async function disconnect(){
    credential=null;interrupt('기기 연결을 해제했습니다.');
    await store.clear();channel?.postMessage('locked');
  }
  function resume(){if(!doc?.hidden)refresh()}
  function start(){
    events.addEventListener?.('online',resume);
    events.addEventListener?.('pageshow',resume);
    events.addEventListener?.('pagehide',()=>interrupt('화면을 다시 열면 최신 명단을 확인합니다.'));
    events.addEventListener?.('offline',()=>interrupt('인터넷 연결이 끊겨 명단을 잠갔습니다.'));
    doc?.addEventListener('visibilitychange',resume);
    if(channel)channel.onmessage=()=>{credential=null;interrupt('다른 창에서 연결이 해제됐습니다.')};
    watch=setInterval(resume,30000);
    const ticket=epoch;
    return store.load().then(async record=>{
      if(ticket!==epoch)return false;
      if(!record){onStatus('최고관리자에게 받은 일회용 초대 링크를 열어 주세요.');return false}
      ensure(hex(record.id,32)&&hex(record.key)&&hex(record.token)&&Number.isSafeInteger(record.seq)&&record.seq>=0);
      credential=record;return refresh();
    }).catch(()=>{lock(error('storage').message);return false});
  }
  // The publishing bridge receives only the scoped device token; the
  // decryption key is never included in a network request.
  const proof=()=>{ensure(isActive()&&credential,'denied');const {id,token,seq}=credential;return {id,token,seq}};
  async function propose(payload){
    const current=credential,ticket=epoch,{id,token,seq}=proof(),rid=randomHex(16);
    const valid=()=>isActive()&&credential===current&&ticket===epoch&&seq===current.seq&&!stopped;
    const box=await sealProposal(current.key,{id,seq,rid},payload);
    ensure(valid(),'changed');
    const body={op:'propose',id,token,seq,rid,box};
    try{await send(body)}
    catch(e){
      if(e.code!=='offline'||!valid())throw e;
      // One retry with the identical encrypted envelope and receipt ID.
      try{await send(body)}
      catch{throw Error('접수 여부를 확인하지 못했습니다. 다시 보내기 전 최고관리자에게 확인해 주세요.')}
    }
    ensure(valid(),'changed');
    return true;
  }
  function stop(){stopped=true;++epoch;credential=null;live=false;clearTimeout(expiry);clearInterval(watch);channel?.close()}
  return {start,refresh,redeem,disconnect,isActive,proof,propose,stop};
}
