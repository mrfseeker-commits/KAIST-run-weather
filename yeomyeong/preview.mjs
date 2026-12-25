// Return plain text for a textContent-only preview. Never stringify a member.
const nameKey=name=>name.normalize('NFC').replace(/\s/gu,'').toLowerCase();
const ids=p=>[p.id,...(p.aliases||[])].filter(Boolean);
const sameVector=(a,b)=>a===b||!!(a&&b&&a.length===b.length&&a.every((n,i)=>n===b[i]));
const sameBundle=(a,b)=>a===b||!!(a&&b&&a.count===b.count&&a.refs.length===b.refs.length&&
  a.refs.every((v,i)=>sameVector(v,b.refs[i])));

function memberPairs(before,after){
  // Finish all ID matches first. A renamed member may have freed a name
  // that another member now uses.
  const byId=new Map(),byName=new Map(),matched=new Map(),used=new Set();
  for(const p of before){
    for(const id of ids(p))byId.set(id,p);
    byName.set(nameKey(p.name),p);
  }
  function link(p,q){
    if(p&&!used.has(p)){matched.set(q,p);used.add(p)}
  }
  for(const q of after){
    const p=ids(q).map(id=>byId.get(id)).find(x=>x&&!used.has(x));
    link(p,q);
  }
  for(const q of after)if(!matched.has(q))link(byName.get(nameKey(q.name)),q);
  return [...before.filter(p=>!used.has(p)).map(p=>[p,null]),...after.map(q=>[matched.get(q),q])];
}

function sampleDiff(p,q){
  const result=[],byId=new Map((q?.added||[]).map(s=>[s.id,s]));
  if(p?.base&&!sameBundle(p.base,q?.base))result.push('기본 등록 묶음 '+p.base.count+'건');
  (p?.added||[]).forEach((s,i)=>{
    const next=byId.get(s.id);
    // The member editor lists a basic bundle ahead of the added samples.
    if(!next||next.date!==s.date||!sameVector(next.vec,s.vec)){
      result.push(s.date+' 등록 '+(i+1+(p.base?1:0))+'번');
    }
  });
  return result;
}

function section(label,source,target,receive){
  const before=source?.members||[],after=target.members;
  const additions=[],removals=[],renames=[];
  for(const [p,q] of memberPairs(before,after)){
    if(p&&q&&p.name!==q.name)renames.push(p.name+' → '+q.name);
    const removed=sampleDiff(p,q),added=sampleDiff(q,p);
    if(!q||removed.length)removals.push((q?'표본만 · ':'회원 · ')+p.name+
      (removed.length?' — '+removed.join(', '):''));
    if(!p||added.length)additions.push((p?'표본만 · ':'회원 · ')+q.name+
      (added.length?' — '+added.join(', '):''));
  }
  const lines=[label+'  '+before.length+'명 → '+after.length+'명'];
  const list=(heading,rows)=>{
    if(!rows.length)return;
    lines.push(heading);
    for(const row of rows)lines.push('  • '+row);
  };
  list(receive?'교체로 이 기기에서 삭제':'삭제 · 복원 차단',removals);
  list('이름 변경',renames);
  list('추가 · 이전 자료 복원 가능',additions);
  if(lines.length===1)lines.push('회원과 얼굴 표본에 변경이 없습니다.');
  return lines.join('\n');
}

export function describeChanges(local,remote,merged,{reconnecting=false,receive=false}={}){
  const mode=reconnecting?'재연결':'최초 연결';
  const intro=receive?'Drive 자료로 이 기기를 교체합니다. Drive에는 쓰지 않습니다.':
    !remote?'Drive에 새 명단을 만듭니다. 기존 파일이 사라진 경우 취소하세요.':
    '이 기기와 Drive의 명단을 합칩니다. 추가 항목에 과거에 삭제한 자료가 없는지 확인하세요.';
  const sections=[mode+' 미리보기\n'+intro,section('이 기기',local,merged,receive)];
  if(!receive)sections.push(section('Drive',remote,merged,false));
  return sections.join('\n\n');
}
