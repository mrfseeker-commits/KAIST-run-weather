import {mergeGalleries,sameGallery} from './merge.mjs?v=ym14';
import {withoutDeleted,inferRemoved} from './vault.mjs?v=ym10';

function stop(code,message){throw Object.assign(new Error(message),{code})}
const missing=()=>stop('missing','드라이브에서 기존 자료를 찾지 못했습니다. 덮어쓰지 않고 중단했습니다.');

// No UI or storage side effects until the entire first/reconnect plan has been
// accepted. Each conditional-write conflict invalidates the previous approval.
export async function reconcile({link,local,known='',cloud,stillCurrent=()=>true,preferRemote=false,
                                review,connecting=false,transition}){
  const check=()=>{
    if(!stillCurrent())stop('stale','회원 자료가 변경되어 다시 확인합니다.');
  };
  let existed=!!(link.base||link.reconnecting||preferRemote||known);
  for(let attempt=0;attempt<3;attempt++){
    check();
    const got=await cloud.download(link,link.base&&!attempt?known:'');
    check();
    const remote=got.unchanged?link.base:got.remote;
    if(!remote&&(existed||got.rev||attempt))missing();
    if(remote)existed=true;
    // An existing connection must never fall through to the normal merge
    // or an initial union while a legacy checkpoint is being upgraded.
    if(connecting&&!link.base&&remote?.migrated)
      stop('migration','Drive가 이전 형식입니다. 기존에 연결한 기기에서 v2 전환을 마친 뒤 새 기기를 연결하세요.');
    if(transition&&(!connecting||link.base)&&(!link.base||local.migrated||link.base.migrated||remote?.migrated)){
      if(!link.base||!remote||got.unchanged||!got.rev)
        stop('migration','자동 전환 보류 · 전체 명단과 동기화 기준본을 확인할 수 없습니다.');
      if(connecting){
        if(preferRemote&&remote.migrated)
          stop('migration','이전 형식은 Drive 자료로 교체할 수 없습니다. 기존 기기에서 먼저 전환하거나 재연결 시 합치기로 일치 여부를 확인하세요.');
        if(!sameGallery(local,remote)||!sameGallery(local,link.base))
          stop('migration','v2 전환 보류 · 재연결할 기기와 Drive, 기준본이 다릅니다. 원본을 유지했습니다.');
        if(!review||!await review({local,remote,merged:local,rev:got.rev,preferRemote,upgrading:true}))
          stop('cancel','미리보기를 취소했습니다. 변경을 적용하지 않았습니다.');
        check();
      }
      return transition(remote,got.rev);
    }
    let merged;
    if(preferRemote){
      // Receiving is read-only. Never resurrect a local deletion or erase a
      // tombstone just to match an older remote. Ask for a reviewed merge.
      merged=await withoutDeleted(remote,local.history,await inferRemoved(link.base,local),
        await inferRemoved(link.base,remote),...(link.base?[link.base.history]:[]));
      if(!sameGallery(merged,remote))stop('deleted','Drive 사본에 이 기기의 삭제 이력이 없습니다. 합치기로 삭제 내역을 먼저 확인하세요.');
    }else merged=remote?await mergeGalleries(link.base,local,remote):local;
    check();
    if(connecting||!link.base||preferRemote){
      if(!review||!await review({local,remote,merged,rev:got.rev,preferRemote}))
        stop('cancel','미리보기를 취소했습니다. 변경을 적용하지 않았습니다.');
      check();
      // Re-read after the user decision even for a download-only plan.
      const verify=await cloud.download(link,got.rev);
      check();
      if(!verify.rev&&existed)missing();
      if(verify.rev!==got.rev||(!verify.unchanged&&!sameGallery(verify.remote,remote)))
        stop('preview','미리보기 중 Drive 자료가 변경되었습니다. 다시 연결해 확인하세요.');
    }
    if(preferRemote||(!remote?.migrated&&sameGallery(merged,remote)))return {merged,rev:got.rev};
    check();
    try{
      const rev=await cloud.upload(link,got.rev,merged);
      return {merged,rev};
    }catch(e){
      if(e.code!=='conflict'||attempt===2)throw e;
    }
  }
}
