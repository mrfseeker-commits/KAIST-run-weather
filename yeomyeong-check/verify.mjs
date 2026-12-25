// No app entry point, no credentials from forms, no writes, no telemetry.
import {loadLink,download,assertLinkCurrent} from '../yeomyeong/drive.mjs?v=ym14';
import {loadVault,assertVaultCurrent} from '../yeomyeong/vault.mjs?v=ym10';
import {sameGallery,mergeGalleries} from '../yeomyeong/merge.mjs?v=ym14';

const result=(state,title,detail)=>({state,title,detail});
const warn=(title,detail)=>result('warn',title,detail);
const noPair=()=>warn('이 브라우저에 저장된 연결 없음','이전에 동기화를 연결한 기기의 같은 브라우저와 프로필에서 확인하세요. 새로 연결하거나 기존 앱을 열 필요는 없습니다.');
const busy=()=>warn('다른 창에서 사용 중','여명 앱을 모두 닫은 다음 다시 확인하세요.');

// Pin an existing database for the duration of a read. Never create a store
// or allow an upgrade, even if the database disappeared after enumeration.
async function pin(name){
  if(typeof indexedDB.databases==='function'&&!(await indexedDB.databases()).some(d=>d.name===name))return null;
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(name);
    let absent=false,blocked=false;
    request.onupgradeneeded=()=>{absent=true;request.transaction.abort()};
    request.onerror=()=>absent?resolve(null):reject(Error());
    request.onblocked=()=>{blocked=true;reject(Error())};
    request.onsuccess=()=>{
      const db=request.result;
      if(blocked||db.version!==1){db.close();reject(Error());return}
      resolve(db);
    };
  });
}
async function examine(){
  const pins=[];
  try{
    const owner=await pin('ym-drive-link-v1');
    if(!owner)return noPair();
    pins.push(owner);
    const link=await loadLink();
    if(!link)return noPair();
    const roster=await pin('ym-attendance-local-v1');
    if(roster)pins.push(roster);
    const local=roster?await loadVault():null;
    // Only the existing read operation. Never call reconcile or upload.
    const first=await download(link,'');
    if(!first.rev||!first.remote)return warn('원격 명단 없음','새 파일 생성이나 덮어쓰기를 하지 않았습니다.');
    const second=await download(link,'');
    if(first.rev!==second.rev||!sameGallery(first.remote,second.remote))return warn('점검 중 원격 변경','잠시 후 다시 확인하세요.');
    const remote=first.remote;
    let outcome;
    if(!local)outcome=warn('Drive 읽기 성공 · 기기 명단 없음','두 번 읽고 복호화했습니다. 기기와 비교할 자료는 없습니다.');
    else if(!link.base)outcome=warn('Drive 읽기 성공 · 기준본 없음','이전 동기화 기준본이 없어 자동 병합을 시도하지 않았습니다.');
    else if(local.migrated||remote.migrated||link.base.migrated){
      if(remote.migrated&&!link.base.migrated)
        outcome=warn('이전 Drive 버전 감지','기준본보다 오래된 원격 형식이라 자동 전환을 보류합니다.');
      else if(!sameGallery(local,remote)||!sameGallery(local,link.base))
        outcome=warn('이전 형식 · 자동 전환 보류','기기·Drive·기준본이 다릅니다. 변경을 적용하지 않았습니다.');
      else outcome=warn('명단 일치 · 자동 전환 가능','두 번 읽기와 복호화에 성공했습니다. 일반 앱에서 백업을 검증한 뒤 전환합니다.');
    }
    else {
      const plan=await mergeGalleries(link.base,local,remote);
      const same=sameGallery(local,remote),push=!sameGallery(plan,remote)||remote.migrated;
      const pull=!sameGallery(plan,local)||local.migrated;
      if(same&&!push&&!pull&&sameGallery(plan,link.base)&&!link.base.migrated)
        outcome=result('pass','Drive와 기기 명단 일치','두 번의 읽기와 복호화, 원격 버전, 회원·표본·삭제 이력 및 기준본을 확인했습니다.');
      else {
        const legacy=remote.migrated||local.migrated||link.base.migrated;
        const pending=[push?'Drive 갱신':'',pull?'기기 갱신':'',(!sameGallery(plan,link.base)||link.base.migrated)?'기준본 갱신':''].filter(Boolean);
        outcome=warn(legacy?'Drive 읽기 성공 · 이전 형식 감지':same?'Drive 읽기 성공 · 기준본 확인 필요':'Drive 읽기 성공 · 변경 대기',
          '두 번의 읽기와 복호화에 성공했습니다. '+(same?'기기와 원격 명단은 일치합니다. ':'')+
          (pending.length?'예상 작업은 '+pending.join(', ')+'입니다. ':'')+'실제 적용은 하지 않았습니다.');
      }
    }
    await assertLinkCurrent();
    if(roster)await assertVaultCurrent();
    return outcome;
  }catch(e){
    if(e.code==='MERGE_CONFLICT')return warn('Drive 읽기 성공 · 병합 충돌','두 사본에 충돌이 있습니다. 어느 쪽도 변경하지 않았습니다.');
    if(e.code==='changed')return busy();
    const labels={missing:'기존 Drive 파일 없음',auth:'기존 연결 인증 거부',offline:'Drive 중계 서버 응답 없음',private:'비공개 상태 확인 필요',data:'원격 복호화 또는 형식 확인 실패',storage:'기기 연결 정보 확인 실패',size:'동기화 크기 제한 초과'};
    return result('fail',labels[e.code]||'비교를 완료하지 못했습니다','저장된 자료는 변경하지 않았습니다. 연결을 해제하거나 사이트 데이터를 지우지 마세요.');
  }finally{for(const db of pins)db.close()}
}
export async function checkDrive(){
  if(!globalThis.indexedDB||!globalThis.crypto?.subtle)return warn('브라우저 저장소 사용 불가','일반 브라우저에서 확인하세요.');
  try{
    return navigator.locks?await navigator.locks.request('ym-personal-sync',{ifAvailable:true},lock=>lock?examine():busy()):await examine();
  }catch{return busy()}
}
