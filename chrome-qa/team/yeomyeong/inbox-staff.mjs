import {similarity,qualityScore} from './inbox-codec.mjs';

// Scope retries to the detection already in memory. Neither set keeps the
// source photo, a thumbnail, a name or a feature vector alive.
const pending=new WeakSet(),sent=new WeakSet();
const edge=144,duplicate=.98;
const description={
  new:'명단에 없는 이름입니다. 새 회원인지 확인해 주세요.',
  correct:'자동으로 찾은 이름을 바로잡았습니다.',
  missing:'자동으로 이름을 찾지 못했거나 등록된 얼굴 표본이 없습니다.',
  low:'기존 표본과 닮은 정도가 낮습니다. 이름을 다시 확인해 주세요.',
  alternate:'이미 인식된 회원입니다. 복장이나 안경, 모자 등이 달라진 경우에만 제안해 주세요.'
};
const stale='사진이나 명단이 바뀌었습니다. 얼굴을 다시 확인해 주세요.';
const retry='검토 요청을 확인하지 못했습니다. 연결 상태를 확인해 주세요.';
const check=(ok,message)=>{if(!ok)throw Error(message)};
function element(tag,text='',className=''){
  const node=document.createElement(tag);
  node.textContent=text;node.className=className;return node;
}
const neat=value=>String(value??'').normalize('NFC').trim().replace(/\s+/gu,' ');
const key=value=>neat(value).replace(/\s/gu,'').toLowerCase();
function member(gallery,raw){
  const k=key(raw);
  return gallery.choices.find(n=>key(n)===k)||neat(raw);
}
function reasonFor(gallery,name,suggested,vec){
  if(!gallery.choices.includes(name))return 'new';
  if(suggested&&key(suggested)!==key(name))return 'correct';
  const refs=gallery.references[name];
  if(!suggested||!refs?.length)return 'missing';
  const best=Math.max(...refs.map(ref=>similarity(vec,ref)));
  return best<(gallery.threshold??.45)+.10?'low':'alternate';
}

// Reject incomplete boxes and any intersection with another detected face,
// even when only a small part of the other face would appear in the crop.
function area(face,faces,image){
  const [x,y,w,h]=face.box??[];
  check([x,y,w,h,image.width,image.height].every(Number.isFinite)&&x>=0&&y>=0&&
    x+w<=image.width&&y+h<=image.height,'얼굴이 잘리지 않은 사진을 골라 주세요.');
  check(Math.min(w,h)>=48,'얼굴이 너무 작습니다. 더 가까이 찍은 사진을 골라 주세요.');
  const side=Math.min(image.width,image.height,Math.ceil(Math.max(w,h)*1.12));
  check(side>=Math.max(w,h),'얼굴 전체가 보이는 사진을 골라 주세요.');
  const left=Math.min(image.width-side,Math.max(0,Math.round(x+(w-side)/2)));
  const top=Math.min(image.height-side,Math.max(0,Math.round(y+(h-side)/2)));
  for(const other of faces){
    if(other===face)continue;
    const [a,b,c,d]=other.box??[];
    check([a,b,c,d].every(Number.isFinite)&&c>0&&d>0&&
      (a>=left+side||b>=top+side||a+c<=left||b+d<=top),
      '다른 사람의 얼굴이 함께 보입니다. 한 명만 보이는 사진을 골라 주세요.');
  }
  return [left,top,side,side];
}

export function proposalPanel({face,faces=[face],image,gallery,input,submit,isCurrent}){
  const panel=element('section','','info'),suggested=face.name;
  panel.sendIfAgreed=async()=>false;
  if(sent.has(face)||pending.has(face)){
    panel.append(element('p','이 얼굴은 이미 검토를 요청했습니다. 오늘 출석만 수정할 수 있습니다.'));
    return panel;
  }
  const details=element('p','이름, 잘라낸 얼굴 사진과 인식용 특징값을 암호화해 최고관리자에게 보냅니다. 검토 요청은 최대 30일 보관하며 승인하면 얼굴 인식용 표본으로 등록합니다.');
  const consent=element('input'),label=element('label','','check');
  consent.type='checkbox';consent.id='proposalConsent';consent.checked=false;consent.autocomplete='off';
  label.append(consent,element('span','이 회원이 위 자료의 전송과 검토, 표본 등록에 동의했습니다.'));
  const row=element('div','','sceneTop'),preview=element('canvas'),note=element('p');
  preview.setAttribute('aria-label','최고관리자에게 보낼 얼굴 부분');
  note.setAttribute('role','status');note.setAttribute('aria-live','polite');
  row.append(preview,note);
  panel.append(element('strong','얼굴 표본 검토 요청 · 선택'),details,label,row);
  let agreedName='';
  function clear(){
    preview.hidden=true;preview.width=preview.height=1;
  }
  function reset(){
    clear();agreedName='';consent.checked=false;
    note.textContent='선택하지 않으면 오늘 출석만 기록합니다.';
  }
  function prepare(name){
    check(isCurrent(),stale);
    check(name&&name===member(gallery,input.value)&&(!agreedName||agreedName===name),
      '회원 이름을 확인한 뒤 다시 동의해 주세요.');
    const rect=area(face,faces,image);
    check(face.vec?.length===128&&Math.abs(Math.hypot(...face.vec)-1)<.001,
      '얼굴을 다시 분석해 주세요.');
    const reason=reasonFor(gallery,name,suggested,face.vec);
    const binding=reason==='new'?'':gallery.bindings?.[name];
    check(reason==='new'||typeof binding==='string'&&/^[a-f0-9]{64}$/.test(binding),stale);
    for(const refs of Object.values(gallery.references)){
      for(const ref of refs)check(similarity(face.vec,ref)<duplicate,
        '이미 등록된 표본과 거의 같습니다. 다른 사진을 골라 주세요.');
    }
    preview.width=preview.height=edge;
    const ctx=preview.getContext('2d',{willReadFrequently:true});
    check(ctx,'사진을 열 수 없습니다. 다시 선택해 주세요.');
    ctx.drawImage(image,...rect,0,0,edge,edge);
    const {data}=ctx.getImageData(0,0,edge,edge);
    let quality;
    try{quality=qualityScore(data,edge,edge,face.box[2])}finally{data.fill(0)}
    check(Number.isInteger(quality)&&quality>=25&&quality<=100,
      '얼굴이 흐리거나 어둡습니다. 더 선명한 사진을 골라 주세요.');
    preview.hidden=false;
    note.textContent=description[reason]+' 사진에 한 사람만 보이는지 확인해 주세요.';
    return {name,binding,reason,quality};
  }
  reset();
  input.addEventListener?.('input',reset);
  consent.onchange=()=>{
    if(!consent.checked){reset();return}
    agreedName=member(gallery,input.value);
    try{prepare(agreedName)}
    catch(e){
      clear();
      note.textContent=(/[가-힣]/.test(e.message)?e.message:'사진을 다시 확인해 주세요.')+
        ' 출석만 기록하려면 선택을 해제하세요.';
    }
  };
  panel.sendIfAgreed=async name=>{
    if(!panel.contains(consent)||!consent.checked)return false;
    check(!pending.has(face)&&!sent.has(face),'이미 검토를 요청했습니다.');
    pending.add(face);
    const wasDisabled=input.disabled;
    input.disabled=true;consent.disabled=true;
    try{
      const info=prepare(name);
      const crop=preview.toDataURL('image/jpeg',0.84);
      check(crop.startsWith('data:image/jpeg;base64,')&&crop.length<75000,
        '얼굴 사진을 준비할 수 없습니다. 다른 사진을 골라 주세요.');
      check(isCurrent()&&consent.checked,stale);
      const receipt=await submit({...info,consent:true,vec:Array.from(face.vec),crop});
      check(receipt===true||receipt?.ok===true,retry);
      sent.add(face);
      note.textContent='최고관리자에게 검토를 요청했습니다.';
      return true;
    }catch(e){
      if(/[가-힣]/.test(e?.message))throw e;
      throw Error(retry);
    }finally{
      pending.delete(face);input.disabled=wasDisabled;consent.disabled=sent.has(face);
      clear();agreedName='';consent.checked=false;
      if(!sent.has(face))note.textContent='다시 요청하려면 회원의 동의를 확인해 주세요.';
    }
  };
  return panel;
}
