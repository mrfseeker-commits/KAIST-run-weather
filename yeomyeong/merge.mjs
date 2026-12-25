// Compare only persisted data. Match scores and centroids are derived again on return.
import {gallery} from './vault.mjs?v=ym8';

const memberKey=name=>name.normalize('NFC').replace(/\s/gu,'').toLowerCase();
const index=g=>new Map((g?.members||[]).map(p=>[memberKey(p.name),p]));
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
  const rows=index(b);
  return a.members.every(p=>sameMember(p,rows.get(memberKey(p.name))));
}
function conflict(what){
  const e=new Error(what+' 동기화를 멈췄습니다. 두 기기의 회원 자료를 확인해 주세요.');
  e.code='MERGE_CONFLICT';
  throw e;
}
const identityIssue=()=>conflict('한 기기의 이름 변경 또는 회원 삭제가 다른 기기의 수정과 겹칩니다.');
const faceIssue=()=>conflict('같은 얼굴 자료가 서로 다른 이름으로 등록됐습니다.');

// v1 has no permanent member ID. Use an original reference or an immutable
// added sample to spot a rename, but never guess from a similar name or face.
function checkMoves(before,left,right){
  const origin=new Map(),ids=new Map();
  for(const [key,p] of before){
    for(const v of p.base?.refs||[])origin.set(JSON.stringify(v),{owner:key});
    for(const s of p.added)origin.set(JSON.stringify(s.vec),{owner:key});
  }
  function scan(side){
    const moved=new Map();
    for(const [key,p] of side){
      for(const s of p.added){
        if(ids.has(s.id)&&!sameSample(s,ids.get(s.id)))conflict('등록 번호가 같은 얼굴 자료의 내용이 다릅니다.');
        ids.set(s.id,s);
      }
      if(side===before||!before.size)continue;
      for(const v of [...(p.base?.refs||[]),...p.added.map(s=>s.vec)]){
        const entry=origin.get(JSON.stringify(v));
        if(!entry)continue;
        const {owner}=entry;
        if(side===left)entry.a=key;else entry.b=key;
        if(owner!==key&&!side.has(owner)){
          if(moved.has(owner)&&moved.get(owner)!==key)identityIssue();
          moved.set(owner,key);
        }
      }
    }
    return moved;
  }
  scan(before);
  const l=scan(left),r=scan(right),renamed=new Map();
  // A single photo can also be relabelled without renaming its owner. Do
  // not restore it under a new name after the other device removed it.
  for(const {owner,a,b} of origin.values()){
    if(a===b||owner===a||owner===b)continue;
    if(l.has(owner)&&l.get(owner)===r.get(owner))continue;
    if(a&&b)faceIssue();
    conflict('한 기기에서 삭제한 얼굴 자료를 다른 기기에서 다른 이름으로 등록했습니다.');
  }
  const unmatchedInsert=[...left.keys(),...right.keys()].some(name=>
    !before.has(name)&&left.has(name)!==right.has(name));
  for(const [key,p] of before){
    if(!left.has(key)&&!right.has(key)){
      if(l.get(key)!==r.get(key))identityIssue();
      const target=l.get(key);
      if(target){
        // Both moved to the same name. Keep the old checkpoint for detecting
        // individual sample removals even after this common rename.
        if(before.has(target)||renamed.has(target))identityIssue();
        renamed.set(target,p);
      }else if(!p.base&&!p.added.length&&unmatchedInsert){
        // A name-only member has no identity marker after a rename.
        identityIssue();
      }
    }
    // A different person may have been added with the destination name.
    if(l.has(key)&&l.get(key)!==r.get(key)&&right.has(l.get(key)))identityIssue();
    if(r.has(key)&&l.get(key)!==r.get(key)&&left.has(r.get(key)))identityIssue();
  }
  return renamed;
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
    if(old){
      if(!sameMember(old,remaining))identityIssue();
      return null;
    }
    return {...remaining,added:mergeSamples([],remaining.added,[],remaining.base)};
  }
  if(a.name!==b.name){
    if(!old||(!sameMember(old,a)&&!sameMember(old,b)))identityIssue();
  }
  const name=a.name===old?.name?b.name:a.name;
  const base=mergeBase(old?.base??null,a.base,b.base);
  return {name,base,added:mergeSamples(old?.added||[],a.added,b.added,base)};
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
export function mergeGalleries(base,local,remote){
  // Null means the devices never shared a checkpoint. In that case absence
  // carries no evidence of a deletion and the initial merge takes the union.
  const before=index(base==null?null:gallery(base));
  const left=index(gallery(local)),right=index(gallery(remote));
  const renamed=checkMoves(before,left,right);
  const members=[];
  for(const key of new Set([...before.keys(),...left.keys(),...right.keys()])){
    const person=mergePerson(before.get(key)||renamed.get(key),left.get(key),right.get(key));
    if(person)members.push(person);
  }
  checkOwners(members);
  return gallery({version:local.version,model:local.model,members});
}
