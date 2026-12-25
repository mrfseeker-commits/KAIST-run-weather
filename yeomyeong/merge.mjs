// Compare only persisted data. Match scores and centroids are derived again on return.
import {gallery,combineHistory,withoutDeleted,inferRemoved,containsPhoto} from './vault.mjs?v=ym10';

const memberKey=name=>name.normalize('NFC').replace(/\s/gu,'').toLowerCase();
const identities=p=>[p.id,...p.aliases];
const union=(a,b)=>[...new Set([...a,...b])].sort();
const sameList=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const cmp=(x,y)=>x<y?-1:x>y?1:0;
const byDate=(x,y)=>cmp(x.date,y.date)||cmp(x.id,y.id);
const sameVec=(a,b,tol=0)=>a.length===b.length && a.every((n,i)=>Math.abs(n-b[i])<=tol);
const samePhoto=(a,b)=>sameVec(a,b,1e-6); // same tolerance as addSample, not face similarity
const sameSample=(a,b)=>a.id===b.id&&a.date===b.date&&sameVec(a.vec,b.vec);
function sameBase(a,b){
  return a===b || !!(a&&b&&a.count===b.count&&a.refs.length===b.refs.length&&
    a.refs.every((v,i)=>sameVec(v,b.refs[i])));
}
function sameMember(a,b){
  if(a===b)return true;
  if(!a||!b||a.name!==b.name||!sameBase(a.base,b.base)||a.added.length!==b.added.length)return false;
  const rows=new Map(b.added.map(x=>[x.id,x]));
  return a.added.every(x=>rows.has(x.id)&&sameSample(x,rows.get(x.id)));
}
export function sameGallery(a,b){
  if(a===b)return true;
  if(!a||!b||a.model!==b.model||a.version!==b.version||a.members.length!==b.members.length)return false;
  if(JSON.stringify(a.history)!==JSON.stringify(b.history))return false;
  const rows=new Map(b.members.map(p=>[p.id,p]));
  return a.members.every(p=>{
    const q=rows.get(p.id);
    return sameMember(p,q)&&sameList(p.aliases,q.aliases)&&sameList(p.former,q.former);
  });
}
function conflict(what){
  const e=new Error(what+' 동기화를 멈췄습니다. 두 기기의 회원 자료를 확인해 주세요.');
  e.code='MERGE_CONFLICT';
  throw e;
}
const identityIssue=()=>conflict('한 기기의 이름 변경 또는 회원 삭제가 다른 기기의 수정과 겹칩니다.');
const faceIssue=()=>conflict('같은 얼굴 자료가 서로 다른 이름으로 등록됐습니다.');

// IDs survive renames. Only initial pairing may unify two independent IDs
// with an identical name, and that plan must be approved in the preview.
function align(before,left,right,first){
  const rows=new Set(),byId=new Map();
  for(const [side,g] of [['old',before],['a',left],['b',right]]){
    for(const p of g?.members||[]){
      const hits=new Set(identities(p).map(k=>byId.get(k)).filter(Boolean));
      if(hits.size>1)identityIssue();
      let row=hits.values().next().value;
      if(!row){row={};rows.add(row)}
      if(row[side])identityIssue();
      row[side]=p;
      for(const id of identities(p))byId.set(id,row);
    }
  }
  const names=new Map();
  for(const row of rows){
    if(row.a)names.set(memberKey(row.a.name),row);
  }
  for(const row of rows){
    if(!row.b)continue;
    const other=names.get(memberKey(row.b.name));
    if(other&&other!==row){
      if(!first||other.old||row.old||other.b||row.a)identityIssue();
      other.b=row.b;rows.delete(row);
    }
  }
  return [...rows];
}
function validateEdits(before,left,right){
  const ids=new Map();
  for(const g of [before,left,right])for(const p of g?.members||[])for(const s of p.added){
    if(ids.has(s.id)&&!sameSample(s,ids.get(s.id)))conflict('등록 번호가 같은 얼굴 자료의 내용이 다릅니다.');
    ids.set(s.id,s);
  }
  // Do this BEFORE tombstone filtering, otherwise a delete can hide a
  // concurrent edit and quietly discard the editing device's local changes.
  for(const {old,a,b} of align(before,left,right,!before)){
    if(!old)continue;
    if((!a&&b&&!sameMember(old,b))||(!b&&a&&!sameMember(old,a)))identityIssue();
    if(a&&b&&a.name!==b.name&&a.name!==old.name&&b.name!==old.name)identityIssue();
  }
}

function mergeBase(old,a,b){
  if(sameBase(a,b))return a;
  if(sameBase(old,a))return b;
  if(sameBase(old,b))return a;
  conflict('기본 얼굴 등록 묶음이 서로 다릅니다.');
}
function mergeSamples(previous,a,b,base){
  // Independent enrolments of one image can have different random IDs.
  // A sample seen at the common checkpoint must survive on both devices;
  // a newly added sample is kept even when the other device was offline.
  const groups=[],known=new Set(previous.map(x=>x.id));
  const l=new Set(a.map(x=>x.id)),r=new Set(b.map(x=>x.id));
  const rows=[previous,a,b].flatMap((list,side)=>list.map(item=>({item,side})));
  rows.sort((x,y)=>byDate(x.item,y.item));
  for(const {item,side} of rows){
    let group=groups.find(g=>samePhoto(g.item.vec,item.vec));
    if(!group){group={item,present:0,current:null};groups.push(group)}
    if(!group.current&&(!known.has(item.id)||(l.has(item.id)&&r.has(item.id))))group.current=item;
    group.present|=1<<side;
  }
  const samples=[];
  for(const {current:item,present} of groups){
    if((present&1)&&present!==7){
      if(item)conflict('한 기기에서 삭제한 얼굴 자료를 다른 기기에서 다시 등록했습니다.');
      continue;
    }
    if(!item)continue;
    if(base?.refs.some(v=>samePhoto(v,item.vec)))continue;
    samples.push(item);
  }
  if(samples.length>40)conflict('한 회원의 추가 얼굴 자료가 40건을 넘습니다. 불필요한 자료를 정리해 주세요.');
  return samples;
}
function mergePerson(old,a,b){
  if(!a||!b){
    const remaining=a||b;
    if(!remaining)return null;
    // A recorded deletion has already removed both copies. Never treat
    // an unexplained omission (e.g. a rolled-back backup) as a deletion.
    if(old)identityIssue();
    return {...remaining,added:mergeSamples([],remaining.added,[],remaining.base)};
  }
  // Gone entries have already been removed from the checkpoint as well.
  // Never propagate an unexplained omission from an older restored copy.
  if(old){
    for(const p of [a,b]){
      if((old.base&&!p.base)||old.added.some(s=>!containsPhoto(p,s.vec)))
        conflict('기준본의 표본이 삭제 기록 없이 사라졌습니다.');
    }
  }
  if(a.name!==b.name&&!old)identityIssue();
  const name=a.name===old?.name?b.name:a.name;
  const base=mergeBase(old?.base??null,a.base,b.base);
  const id=b.id,aliases=union(identities(a),identities(b)).filter(k=>k!==id);
  return {id,aliases,former:union(a.former,b.former),name,base,added:mergeSamples(old?.added||[],a.added,b.added,base)};
}
function checkOwners(members){
  const rows=[];
  for(const p of members){
    for(const v of p.base?.refs||[])rows.push({name:p.name,v});
    for(const x of p.added)rows.push({name:p.name,v:x.vec});
  }
  // Exact duplicates must be adjacent or within the tolerance window.
  rows.sort((a,b)=>a.v[0]-b.v[0]);
  for(let i=0;i<rows.length;i++){
    const a=rows[i];
    for(let j=i+1;j<rows.length&&rows[j].v[0]-a.v[0]<=1e-6;j++){
      if(a.name!==rows[j].name&&samePhoto(a.v,rows[j].v))faceIssue();
    }
  }
}
export async function mergeGalleries(base,local,remote){
  validateEdits(base,local,remote);
  const h=combineHistory(base?.history||combineHistory(),local.history,remote.history,
    await inferRemoved(base,local),await inferRemoved(base,remote));
  const [before,left,right]=await Promise.all([base,local,remote].map(g=>g&&withoutDeleted(g,h)));
  const members=[];
  for(const {old,a,b} of align(before,left,right,!base)){
    const person=mergePerson(old,a,b);
    if(person)members.push(person);
  }
  checkOwners(members);
  return gallery({version:2,model:local.model,members,history:h});
}
