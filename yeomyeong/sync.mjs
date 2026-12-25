import {mergeGalleries,sameGallery} from './merge.mjs';

function stop(code,message){throw Object.assign(new Error(message),{code})}
// Rev is usable only with the exact gallery we last acknowledged. A changed
// Drive revision forces a fresh read before we can offer a new write.
export async function reconcile({link,local,known='',cloud,stillCurrent=()=>true,preferRemote=false}){
  const check=()=>{
    if(!stillCurrent())stop('stale','회원 자료가 변경되어 다시 확인합니다.');
  };
  for(let attempt=0;attempt<3;attempt++){
    check();
    const got=await cloud.download(link,link.base&&!attempt?known:'');
    check();
    const remote=got.unchanged?link.base:got.remote;
    if(!remote&&(link.base||preferRemote||got.rev))stop('missing','드라이브에서 기존 자료를 찾지 못했습니다. 덮어쓰지 않고 중단했습니다.');
    if(preferRemote)return {merged:remote,rev:got.rev};
    const merged=remote?mergeGalleries(link.base,local,remote):local;
    if(sameGallery(merged,remote))return {merged,rev:got.rev};
    check();
    try{
      const rev=await cloud.upload(link,got.rev,merged);
      return {merged,rev};
    }catch(e){
      if(e.code!=='conflict'||attempt===2)throw e;
    }
  }
}
