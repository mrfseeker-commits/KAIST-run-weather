import {checkCache} from './cache.mjs?v=ym14';
const byId=id=>document.getElementById(id);
const button=byId('start'),copy=byId('copy');
const labels={wait:'대기',active:'확인 중',pass:'통과',warn:'확인 필요',fail:'실패'};
function show(id,{state,title,detail}){
  const row=byId(id);row.dataset.state=state;
  row.querySelector('span').textContent=labels[state];
  row.querySelector('h3').textContent=title;
  row.querySelector('p').textContent=detail;
}
button.disabled=false;
let summary='';
button.onclick=async()=>{
  if(button.disabled)return;
  button.disabled=true;button.textContent='점검 중…';copy.hidden=true;
  show('drive',{state:'wait',title:'캐시 확인 후 진행',detail:'이 앱의 기존 연결만 사용합니다.'});
  show('cache',{state:'active',title:'캐시 갱신 및 확인 중',detail:'인터넷에 연결한 상태로 기다려 주세요.'});
  try{
    const cache=await checkCache();show('cache',cache);
    let drive={state:'warn',title:'Drive 점검 보류',detail:'배포 버전을 확인한 뒤 다시 시도하세요.'};
    if(cache.state==='pass'){
      show('drive',{state:'active',title:'저장된 연결 확인 중',detail:'연결된 경우 실제 Drive를 두 번 읽습니다.'});
      const {checkDrive}=await import('./verify.mjs?v=ym14');
      drive=await checkDrive();
    }
    show('drive',drive);
    summary=['여명 v2.1.0 · '+new Date().toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})+' KST',
      '캐시 · '+cache.title,'Drive · '+drive.title,drive.detail,'회원 자료 쓰기 없음'].join('\n');
    byId('report').textContent=summary;byId('out').hidden=false;copy.hidden=false;copy.textContent='결과 복사';
  }catch{
    show('drive',{state:'fail',title:'점검 모듈을 열지 못했습니다',detail:'인터넷 연결을 확인하고 다시 시도하세요.'});
    byId('out').hidden=true;
  }finally{button.textContent='다시 점검';button.disabled=false}
};
copy.onclick=async()=>{
  try{await navigator.clipboard.writeText(summary);copy.textContent='복사 완료'}
  catch{copy.textContent='아래 결과를 길게 눌러 복사하세요'}
};
