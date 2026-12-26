// Pure planning. No database or network access. All candidates are checked
// against one original snapshot, including multiple samples of one member.
import * as V from './vault.mjs?v=ym10';
import {similarity} from './inbox-codec.mjs';

const ensure=(ok,message)=>{if(!ok)throw Error(message)};
const nameKey=name=>name.normalize('NFC').replace(/\s/gu,'').toLowerCase();
const stale='회원 또는 표본이 변경됐습니다. 이전 요청을 반려하고 최신 명단으로 다시 확인하세요.';
const samples=p=>[...(p.base?.refs||[]),...p.added.map(s=>s.vec)];
const idOK=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);

export function comparison(g,data){
  const scores=(g.references[data.name]||[]).map(v=>similarity(v,data.vec));
  let other=-1,otherName='';
  for(const [name,refs] of Object.entries(g.references)){
    if(name===data.name)continue;
    for(const ref of refs){
      const score=similarity(ref,data.vec);
      if(score>other){other=score;otherName=name}
    }
  }
  return {best:scores.length?Math.max(...scores):null,other,otherName};
}

export async function planBatch(gallery,items,binding){
  ensure(Array.isArray(items)&&items.length>0&&items.length<=200,'검토할 요청을 선택하세요.');
  ensure(!gallery.migrated,'먼저 v2 동기화를 완료하세요.');
  const used=new Set(),revisions=new Map(),original=new Map(gallery.members.map(p=>[nameKey(p.name),p]));
  let next=gallery,added=0,already=0,mode=null;
  for(const item of items){
    const {rid,data:d,status,expires}=item;
    ensure(idOK(rid)&&!used.has(rid)&&['pending','held'].includes(status),'중복 또는 다른 기기에서 검토 중인 요청입니다.');
    ensure(Number.isSafeInteger(expires)&&expires>Date.now(),'보관 기간이 지난 요청입니다.');
    used.add(rid);
    ensure(d?.consent===true&&typeof d.name==='string'&&d.name.trim()===d.name&&
      ['new','correct','missing','low','alternate'].includes(d.reason),'요청 내용과 동의를 확인하세요.');
    ensure(Number.isInteger(d.quality)&&d.quality>=25&&d.quality<=100,'사진 품질이 낮아 승인할 수 없습니다.');
    ensure(Array.isArray(d.vec)&&d.vec.length===128&&d.vec.every(Number.isFinite)&&
      Math.abs(Math.hypot(...d.vec)-1)<.001,'잘못된 얼굴 표본입니다.');
    const isNew=d.reason==='new',key=nameKey(d.name),person=original.get(key);
    ensure(mode===null||mode===isNew,'신규 회원은 기존 회원과 나누어 심사하세요.');
    mode=isNew;
    // The request ID also serves as the sample's random ID. A retry after a
    // lost receipt can close a previously saved batch but can never insert twice.
    const prior=person?.added.find(s=>s.id===rid);
    if(prior){
      ensure(person.name===d.name&&similarity(prior.vec,d.vec)>1-1e-12,'요청 이력이 다릅니다.');
      already++;continue;
    }
    ensure(!gallery.history.samples.includes(rid),'이전에 삭제한 표본입니다.');
    if(isNew){
      ensure(d.binding===''&&!person&&!next.members.some(p=>nameKey(p.name)===key),'기존 이름 또는 이미 등록된 신규 회원입니다.');
    }else{
      ensure(person&&person.name===d.name,stale);
      if(!revisions.has(key))revisions.set(key,await binding(person));
      ensure(d.binding===revisions.get(key)&&/^[a-f0-9]{64}$/.test(d.binding),stale);
    }
    for(const p of next.members){
      ensure(!p.added.some(s=>s.id===rid),'요청 번호가 겹칩니다.');
      ensure(!samples(p).some(v=>similarity(v,d.vec)>=.98),'기존 표본 또는 함께 선택한 요청과 거의 같은 사진입니다.');
    }
    // addSample creates missing names. Only an explicitly separate new member
    // decision may do that here. Verify all tombstones again on the final copy.
    const raw=V.pack(V.addSample(next,d.name,d.vec));
    const target=raw.members.find(p=>p.name===d.name);
    ensure(target&&(!person||target.id===person.id),stale);
    target.added.at(-1).id=rid;
    next=V.gallery(raw);added++;
  }
  await V.assertLive(next);
  return {next,added,already};
}

// A short, server-side reservation serializes competing administrators. The
// verified source is fetched again after the human review, never reused blindly.
export async function approveBatch({admin,items,readVerified,commit,expected}){
  const {batch}=await admin.review('reserve',items.map(x=>x.rid),items.map(x=>x.status));
  let written=false;
  try{
    const source=await readVerified();
    ensure(source.gallery===expected,'검토 중 회원 자료가 변경되었습니다. 다시 확인하세요.');
    const plan=await planBatch(source.gallery,items,admin.binding);
    const check=async()=>{await admin.finish('check',batch)};
    ensure(await source.validate(),'승인 도중 기준본이 변경됐습니다.');
    if(plan.added)await commit(source.gallery,plan.next,check);
    else await check();
    written=true;
    await admin.finish('approve',batch);
    return plan;
  }catch(e){
    if(!written&&!e.uncertain)await admin.finish('release',batch).catch(()=>{});
    if(written)throw Error('저장은 완료됐지만 처리 기록을 확인하지 못했습니다. 2분 후 다시 열어 승인 기록을 정리하세요.');
    throw e;
  }
}
