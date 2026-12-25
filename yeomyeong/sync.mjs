import {mergeGalleries,sameGallery} from './merge.mjs?v=ym13';
import {withoutDeleted,inferRemoved} from './vault.mjs?v=ym9';

function stop(code,message){throw Object.assign(new Error(message),{code})}
const missing=()=>stop('missing','드라이브에서 기존 자료를 찾지 못했습니다. 덮어쓰지 않고 중단했습니다.');

// No UI or storage side effects until the entire first/reconnect plan has been
// accepted. Each conditional-write conflict invalidates the previous approval.
export async function reconcile({link,local,known='',cloud,stillCurrent=()=>true,preferRemote=false,
                                review,connecting=false}){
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
