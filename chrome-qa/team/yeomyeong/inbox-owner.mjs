import {approveBatch,comparison,planBatch} from './inbox-plan.mjs';
import {matchFaces} from './core.mjs';
import {similarity} from './inbox-codec.mjs';
const $=id=>document.getElementById(id);
const reasons={correct:'이름 수정',missing:'미인식',low:'낮은 유사도',alternate:'다른 모습',new:'신규 회원'};
const decisions={approved:'승인',rejected:'반려',revoked:'권한 회수로 폐기',expired:'기간 만료'};
const priority=['correct','missing','low','alternate','new'];
const date=ms=>new Date(ms).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
function el(tag,text,cls=''){const node=document.createElement(tag);node.className=cls;node.textContent=text||'';return node}
function check(ok,text){if(!ok)throw Error(text)}
const changed='화면이 바뀌었습니다. 요청을 새로 불러오세요.';
export function mountInbox({getAdmin,readVerified,commit,backup,comparePhoto,publish,run}){
  let items=[],mode=false,selection=[],preview=null,generation=0,expiry,working=false;
  const root=$('reviewInbox'),zone=$('reviewZone'),message=$('inboxMessage');
  const status=(text,bad=false)=>{message.textContent=text;message.classList.toggle('issue',bad)};
  const selected=()=>selection.filter(x=>x.checkbox.checked).map(x=>x.item);
  function invalidate(){
    preview=null;$('approvalConfirm').checked=false;$('confirmBatch').disabled=true;
    $('reviewSummary').hidden=true;$('compareResults').replaceChildren();
    $('compareFile').value='';$('reviewNames').replaceChildren();$('reviewTitle').textContent='';
  }
  function reset(){
    generation++;clearTimeout(expiry);
    items=[];selection=[];invalidate();zone.hidden=true;
    $('proposals').replaceChildren();$('decisions').replaceChildren();
    $('requestCount').textContent='검토하기 ›';status('');
  }
  function update(){
    const picked=selected();
    const selectable=selection.filter(x=>x.valid&&x.item.status==='pending');
    $('chooseValid').checked=!!selectable.length&&selectable.every(x=>x.checkbox.checked);
    $('chooseValid').disabled=working||!selectable.length;
    $('pickedCount').textContent=picked.length+'건 선택';
    $('previewBatch').disabled=working||!picked.length||selection.some(x=>x.checkbox.checked&&!x.valid);
    $('holdBatch').disabled=working||!picked.length||picked.some(x=>x.status!=='pending'||x.recovered);
    $('rejectBatch').disabled=working||!picked.length||picked.some(x=>x.recovered);
    $('confirmBatch').disabled=working||!preview||!$('approvalConfirm').checked;
    for(const x of selection)x.checkbox.disabled=working||x.item.status==='reserved';
    for(const id of ['loadInbox','memberMode','newMode','saveBefore','approvalConfirm','compareFile'])$(id).disabled=working;
  }
  function action(fn){
    if(working||!getAdmin())return;
    return run(async()=>{
      working=true;update();
      try{await fn()}catch(e){
        invalidate();
        status(/[가-힣]/.test(e.message)?e.message:'요청을 확인하지 못했습니다. 새로 불러오세요.',true);
      }finally{working=false;update()}
    });
  }
  function render(){
    selection=[];invalidate();zone.hidden=false;
    const out=$('proposals');out.replaceChildren();
    for(const fresh of [false,true]){
      const btn=$(fresh?'newMode':'memberMode');
      btn.className=mode===fresh?'primary small':'light small';
      btn.setAttribute('aria-pressed',String(fresh===mode));
      btn.textContent=(fresh?'신규 회원 ':'기존 회원 ')+items.filter(i=>(i.data?.reason==='new')===fresh).length;
    }
    const groups=new Map();
    for(const item of items){
      const d=item.data;
      if((d?.reason==='new')!==mode)continue;
      const name=d?.name||'내용 확인 불가';
      if(!groups.has(name))groups.set(name,[]);
      groups.get(name).push(item);
    }
    if(!groups.size)out.append(el('p','검토할 요청이 없습니다.','fine'));
    for(const [name,rows] of groups){
      const section=el('section','','reviewGroup'),bar=el('div','','between');
      const group=el('button','회원별 선택','light small');group.type='button';
      const entries=[];
      bar.append(el('h4',name+' · '+rows.length+'건'),group);section.append(bar);
      group.onclick=()=>{
        if(working)return;
        const eligible=entries.filter(x=>x.valid&&x.item.status==='pending');
        const value=!eligible.every(x=>x.checkbox.checked);
        for(const row of eligible)row.checkbox.checked=value;
        invalidate();update();
      };
      for(const item of rows){
        const d=item.data,line=el('label','','reviewCandidate'),checkbox=el('input'),copy=el('div');
        checkbox.type='checkbox';checkbox.autocomplete='off';
        checkbox.setAttribute('aria-label',name+' '+(d?reasons[d.reason]:'오류')+' 선택');
        checkbox.onchange=()=>{invalidate();update()};
        const x={item,checkbox,valid:!item.issue&&item.status!=='reserved'};
        selection.push(x);entries.push(x);
        line.append(checkbox);
        if(d){
          const photo=el('img');photo.src=d.crop;photo.alt=name+' 검토용 얼굴';photo.width=88;photo.height=88;
          line.append(photo);
        }
        const state=item.status==='held'?'보류':item.status==='reserved'?'다른 기기 처리 중':'대기';
        copy.append(el('strong',(d?reasons[d.reason]:'손상된 요청')+' · '+state));
        if(d){
          copy.append(el('span','기존 '+item.count+'건 · 품질 '+d.quality+'점'));
          if(item.score.best!==null)copy.append(el('span','기존 표본과 유사도 '+item.score.best.toFixed(3)));
          if(item.warning)copy.append(el('span',item.warning,'problem'));
        }
        copy.append(el('span',item.label+' · '+date(item.created)),el('span',date(item.expires)+' 만료'));
        if(item.issue)copy.append(el('span',item.issue,'problem'));
        line.append(copy);section.append(line);
      }
      group.disabled=!entries.some(x=>x.valid&&x.item.status==='pending');
      out.append(section);
    }
    update();
  }
  async function reload(note=''){
    reset();const ticket=generation,admin=getAdmin();
    status('요청을 확인하고 있습니다.');
    const data=await admin.inbox();
    if(ticket!==generation||!root.open)return;
    const source=data.items.length?await readVerified():null;
    const sorted=data.items.sort((a,b)=>priority.indexOf(a.data?.reason)-priority.indexOf(b.data?.reason)||b.data?.quality-a.data?.quality||a.created-b.created);
    const seen=[];
    for(const item of sorted){
      if(ticket!==generation||!root.open)return;
      const d=item.data;
      if(!d){item.issue='요청을 열 수 없습니다. 반려만 가능합니다.';continue}
      item.count=source.gallery.samples[d.name]||0;item.score=comparison(source.gallery,d);
      if(item.score.other>=.45&&item.score.other>=(item.score.best??-1)-.07)
        item.warning='다른 회원과도 유사합니다. '+item.score.otherName+' 확인 필요';
      if(item.score.best!==null&&item.score.best<.35)item.warning='기존 표본과 차이가 큽니다. 이름을 다시 확인하세요.';
      if(item.status==='reserved')continue;
      try{
        const p=await planBatch(source.gallery,[item],admin.binding);
        item.recovered=!!p.already;
        if(p.already)item.warning='이미 저장돼 있습니다. 재승인하면 처리 기록만 정리합니다.';
      }catch(e){item.issue=e.message;continue}
      if(seen.some(x=>similarity(x.vec,d.vec)>=.98))item.issue='대기 중인 다른 요청과 중복됩니다. 한 건만 승인하세요.';
      else seen.push(d);
    }
    if(ticket!==generation||!root.open)return;
    items=sorted;
    $('requestCount').textContent='미처리 '+items.length+'건';
    const log=$('decisions');
    for(const x of data.history)log.append(el('p',date(x.at)+' · '+(decisions[x.status]||'처리 완료')+' · '+x.rid.slice(-6)));
    if(!data.history.length)log.append(el('p','최근 처리 기록이 없습니다.'));
    render();status(note||'요청 '+items.length+'건 · 보류 '+items.filter(i=>i.status==='held').length+'건');
    const delay=Math.min(300000,...items.map(x=>Math.max(1,x.expires-Date.now())));
    expiry=setTimeout(()=>{reset();status('사진 보호를 위해 검토 화면을 비웠습니다. 새로 불러오세요.')},delay);
  }
  function decide(actionName){
    return action(async()=>{
      const picked=selected();
      check(picked.length,'먼저 요청을 선택하세요.');
      if(actionName==='reject'&&!confirm('선택한 요청 '+picked.length+'건을 반려하고 검토용 사진과 특징값을 지울까요?'))return;
      const {gallery}=await readVerified();
      const ids=new Set(picked.map(x=>x.rid));
      check(!gallery.members.some(p=>p.added.some(s=>ids.has(s.id)))&&!gallery.history.samples.some(x=>ids.has(x)),
        '이미 원본에 반영된 요청입니다. 반려하지 말고 승인 기록을 확인하세요.');
      await getAdmin().review(actionName,picked.map(x=>x.rid),picked.map(x=>x.status));
      await reload(picked.length+'건 '+(actionName==='hold'?'보류':'반려')+' 완료');
    });
  }
  $('loadInbox').onclick=()=>action(()=>reload());
  $('saveBefore').onclick=()=>action(backup);
  $('memberMode').onclick=()=>{mode=false;render()};
  $('newMode').onclick=()=>{mode=true;render()};
  $('chooseValid').onchange=()=>{
    for(const x of selection)x.checkbox.checked=x.valid&&x.item.status==='pending'&&$('chooseValid').checked;
    invalidate();update();
  };
  $('holdBatch').onclick=()=>decide('hold');
  $('rejectBatch').onclick=()=>decide('reject');
  $('previewBatch').onclick=()=>action(async()=>{
    const ticket=generation,picked=selected(),source=await readVerified();
    const plan=await planBatch(source.gallery,picked,getAdmin().binding);
    check(ticket===generation&&root.open,changed);
    invalidate();preview={picked,before:source.gallery,next:plan.next};
    $('reviewTitle').textContent=(mode?'신규 회원 심사':'승인 전 확인')+' · '+picked.length+'건';
    for(const name of new Set(picked.map(x=>x.data.name))){
      $('reviewNames').append(el('p',name+' · 표본 '+(source.gallery.samples[name]||0)+'건 → '+(plan.next.samples[name]||0)+'건'));
    }
    $('confirmText').textContent=(mode?'신규 가입과 실명을 확인했습니다. ':'')+'선택한 얼굴과 이름, 동의를 확인했습니다. 승인 전 백업 후 반영합니다.';
    $('confirmBatch').textContent=mode?'신규 회원 승인':'일괄 승인';
    $('reviewSummary').hidden=false;
    status('승인 전까지 기기와 Drive의 원본은 유지됩니다.');
  });
  $('compareFile').onchange=()=>action(async()=>{
    const file=$('compareFile').files?.[0],p=preview,output=$('compareResults');
    $('compareFile').value='';$('approvalConfirm').checked=false;
    if(!file||!p)return;
    output.textContent='이 기기에서만 비교하는 중…';
    const faces=await comparePhoto(file);
    check(p===preview&&root.open,changed);
    const before=matchFaces(faces,p.before),after=matchFaces(faces,p.next);
    output.replaceChildren(el('p','얼굴 '+faces.length+'명 · 승인 전 → 승인 후 예상'));
    for(const [i,face] of faces.entries()){
      const row=el('div','','reviewComparison');
      const reused=p.picked.some(x=>similarity(x.data.vec,face.vec)>=.98)||
        p.before.members.some(m=>m.added.some(s=>similarity(s.vec,face.vec)>=.98)||(m.base?.refs||[]).some(v=>similarity(v,face.vec)>=.98));
      row.append(face.thumb,el('span',(before[i]||'미인식')+' → '+(after[i]||'미인식')+(reused?' · 등록 사진과 유사하여 별도 검증에서 제외':'')));
      output.append(row);
    }
  });
  $('approvalConfirm').onchange=update;
  $('confirmBatch').onclick=()=>action(async()=>{
    const p=preview;
    check(p&&$('approvalConfirm').checked&&root.open,'승인할 명단과 동의를 확인하세요.');
    invalidate();
    status('백업과 원본을 확인하고 있습니다.');
    const result=await approveBatch({admin:getAdmin(),items:p.picked,readVerified,commit,expected:p.before});
    const note='승인 완료 · 표본 '+result.added+'건 추가'+(result.already?' · 이미 반영 '+result.already+'건':'');
    reset();
    try{await publish()}catch{status(note+' · 운영진 전송 대기 중입니다. 운영진 관리에서 지금 갱신을 눌러 주세요.',true);return}
    if(root.open)await reload(note);
  });
  root.ontoggle=()=>{if(!root.open)reset();else if(getAdmin())action(()=>reload())};
  window.addEventListener('pagehide',reset);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)reset()});
  return {reset};
}
