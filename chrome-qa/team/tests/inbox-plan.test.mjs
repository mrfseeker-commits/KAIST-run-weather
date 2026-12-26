// Synthetic 128-dimensional vectors only. Payloads represent already-opened
// proposals; the JPEG envelope has its own tests in inbox-codec.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import * as V from '../yeomyeong/vault.mjs?v=ym10';
import {memberBinding} from '../yeomyeong/inbox-codec.mjs';
import {planBatch,approveBatch} from '../yeomyeong/inbox-plan.mjs';

const key=randomBytes(32).toString('hex');
const binding=async member=>memberBinding(key,member);
const id=()=>randomBytes(16).toString('hex');
const vec=k=>Array.from({length:128},(_,i)=>Number(i===k));
const member=(g,name)=>g.members.find(p=>p.name===name);
const roster=()=>V.addMember(V.addMember(V.createGallery(),'TESTA'),'TESTB');
const ttl=30*86400000;
function angled(k,j,cosine){
  const v=vec(k);
  v[k]=cosine;v[j]=Math.sqrt(1-cosine*cosine);
  return v;
}
async function item(g,name,k){
  const p=member(g,name),created=Date.now()-1000;
  return {id:id(),seq:3,rid:id(),status:'pending',created,expires:created+ttl,
    data:{name,binding:p?await binding(p):'',reason:p?'missing':'new',vec:vec(k),
      consent:true,quality:85,crop:'synthetic-crop-only'}};
}

async function plan(g,items,shouldFail=false){
  const original=V.pack(g),entries=structuredClone(items);
  try{
    const result=planBatch(g,items,binding);
    if(shouldFail)return await assert.rejects(result);
    return await result;
  }
  finally{
    assert.deepEqual(V.pack(g),original,'원본 명단과 삭제 이력 유지');
    assert.deepEqual(items,entries,'원본 제안 유지');
  }
}

// Keep the immutability checks outside assert.rejects so an accidental
// mutation can never satisfy a negative test.
const rejectPlan=(g,items)=>plan(g,items,true);

test('기존 여러 회원을 함께 검토하고 영구 회원 ID와 각 제안 번호를 보존',async()=>{
  const g=roster(),a=await item(g,'TESTA',1),b=await item(g,'TESTB',2);
  const {next,added,already}=await plan(g,[a,b]);
  assert.equal(added,2);assert.equal(already,0);assert.equal(next.members.length,2);
  for(const entry of [a,b]){
    const p=member(next,entry.data.name);
    assert.equal(p.id,member(g,p.name).id);
    assert.equal(p.added.length,1);assert.equal(p.added[0].id,entry.rid);
    assert.deepEqual(p.added[0].vec,entry.data.vec);
  }
  assert.doesNotMatch(JSON.stringify(V.pack(next)),/synthetic-crop-only/);
  await V.assertLive(next);
});

test('한 회원의 두 제안을 동일한 변경 전 기준으로 검증',async()=>{
  const g=roster(),a=await item(g,'TESTA',1),b=await item(g,'TESTA',2);
  a.data.quality=25;
  const {next,added,already}=await plan(g,[a,b]);
  assert.equal(added,2);assert.equal(already,0);
  assert.deepEqual(member(next,'TESTA').added.map(x=>x.id).sort(),[a.rid,b.rid].sort());
  assert.equal(member(next,'TESTB').added.length,0);
});

test('보류 요청은 검토 재개 시에만 선택하며 만료·예약 중 항목은 반영 금지',async()=>{
  const g=roster(),a=await item(g,'TESTA',1);
  const held={...a,status:'held'};
  assert.equal((await plan(g,[held])).added,1);
  const expires=Date.now()-1;
  for(const p of [held,a])await rejectPlan(g,[{...p,created:expires-ttl,expires}]);
  await rejectPlan(g,[{...a,status:'reserved'}]);
});

test('수정·이름 변경·다른 회원에 대한 기존 서명은 묶음 전체 거절',async()=>{
  const g=roster(),a=await item(g,'TESTA',1),b=await item(g,'TESTB',2);
  const changed=V.addSample(g,'TESTB',vec(10));
  await rejectPlan(changed,[a,b]);
  await rejectPlan(await V.renameMember(g,'TESTB','TESTC'),[a,b]);
  await rejectPlan(g,[a,{...b,data:{...b.data,binding:a.data.binding}}]);
  await rejectPlan(g,[{...a,data:{...a.data,name:'testa'}}]);
});

test('신규 회원은 명시적 신규 사유와 빈 연결값 필요, 기존 회원과 혼합 불가',async()=>{
  const g=roster(),n=await item(g,'TESTC',3),a=await item(g,'TESTA',1);
  const {next,added,already}=await plan(g,[n]);
  assert.equal(added,1);assert.equal(already,0);
  assert.equal(next.members.length,3);assert.equal(member(next,'TESTC').added[0].id,n.rid);
  await rejectPlan(g,[a,n]);
  await rejectPlan(g,[n,a]);
  for(const patch of [{reason:'missing'},{binding:a.data.binding},{name:'TESTA'},{name:'testa'}]){
    await rejectPlan(g,[{...n,data:{...n.data,...patch}}]);
  }
});

test('탈퇴자·이전 이름의 신규 재등록과 오래된 제안 차단',async()=>{
  const g=roster(),a=await item(g,'TESTA',1);
  const renamed=await V.renameMember(g,'TESTA','TESTC');
  const deleted=await V.removeMember(renamed,'TESTC');
  await rejectPlan(deleted,[a]);
  for(const name of ['TESTA','TESTC','testc']){
    await rejectPlan(deleted,[await item(deleted,name,7)]);
  }
});

test('삭제한 표본은 신규 요청 번호·다른 회원·기본 묶음·근소한 오차로 다시 추가되지 않음',async()=>{
  const g=V.addSample(roster(),'TESTA',vec(4)),rid=member(g,'TESTA').added[0].id;
  const removed=await V.removeSample(g,'TESTA',rid);
  for(const name of ['TESTA','TESTB']){
    const p=await item(removed,name,4);
    await rejectPlan(removed,[p]);
    p.data.vec[5]=5e-7;
    await rejectPlan(removed,[p]);
  }
  const blocked=await item(removed,'TESTA',6);blocked.rid=rid;
  await rejectPlan(removed,[blocked]);
  const raw=V.pack(roster());member(raw,'TESTA').base={count:2,refs:[vec(7),vec(8)]};
  const cleared=await V.removeSample(V.gallery(raw),'TESTA','base');
  await rejectPlan(cleared,[await item(cleared,'TESTA',8)]);
});

test('기존 표본 또는 묶음 내 다른 제안과 0.98 이상 유사하면 중단',async()=>{
  const g=V.addSample(roster(),'TESTA',vec(0));
  for(const cosine of [.98,.995,1]){
    const b=await item(g,'TESTB',1);b.data.vec=angled(0,1,cosine);
    await rejectPlan(g,[b]);
    const a=await item(g,'TESTA',2);
    b.data.vec=angled(2,3,cosine);
    await rejectPlan(g,[a,b]);
  }
});

test('같은 요청 번호 재시도 시 중복 등록하지 않고 다른 내용·회원은 거절',async()=>{
  const g=roster(),a=await item(g,'TESTA',1);
  const saved=(await plan(g,[a])).next;
  const persisted=await V.readGallery(JSON.parse(JSON.stringify(V.pack(saved))));
  const {next,added,already}=await plan(persisted,[a]);
  assert.equal(added,0);assert.equal(already,1);
  assert.deepEqual(V.pack(next),V.pack(persisted));
  await rejectPlan(persisted,[{...a,data:{...a.data,vec:vec(9)}}]);
  const other=await item(persisted,'TESTB',2);other.rid=a.rid;
  await rejectPlan(persisted,[other]);
});

test('빈 묶음, 같은 요청의 이중 선택, 동의·품질·차원·수치 오류가 있으면 부분 반영 금지',async()=>{
  const g=roster(),a=await item(g,'TESTA',1),b=await item(g,'TESTB',2);
  await rejectPlan(g,[]);
  await rejectPlan(g,[a,a]);
  await rejectPlan(g,[a,{...b,rid:a.rid}]);
  await rejectPlan(g,[a,{...b,rid:'bad'}]);
  for(const patch of [{consent:false},{quality:24},{vec:[1,0]},{vec:Array(128).fill(0)},
      {vec:[NaN,...vec(7).slice(1)]}]){
    await rejectPlan(g,[a,{...b,data:{...b.data,...patch}}]);
  }
});

test('승인 순서는 예약, 원본 재확인, 예약 검증, 저장, 처리 확정',async()=>{
  const g=roster(),a=await item(g,'TESTA',1),batch=id(),calls=[];
  const admin={binding,
    async review(action,rids){calls.push(action);assert.deepEqual(rids,[a.rid]);return {batch}},
    async finish(action,b){assert.equal(b,batch);calls.push(action)}};
  const readVerified=async()=>({gallery:g,validate:async()=>{calls.push('validate');return true}});
  const commit=async(original,next,check)=>{
    assert.equal(original,g);assert.equal(member(next,'TESTA').added[0].id,a.rid);
    await check();calls.push('write');
  };
  const {next}=await approveBatch({admin,items:[a],readVerified,commit,expected:g});
  assert.deepEqual(calls,['reserve','validate','check','write','approve']);
  calls.length=0;
  const retry=await approveBatch({admin,items:[a],readVerified:async()=>({gallery:next,validate:async()=>true}),commit,expected:next});
  assert.equal(retry.already,1);assert.deepEqual(calls,['reserve','check','approve']);
});

test('검토 중 원본 변경, 검증 실패, 권한 회수는 모두 저장 없이 예약 해제',async()=>{
  for(const reason of ['changed','invalid','revoked']){
    const g=roster(),a=await item(g,'TESTA',1),calls=[];
    const admin={binding,review:async()=>({batch:id()}),async finish(action){
      calls.push(action);if(action==='check'&&reason==='revoked')throw Error('revoked');
    }};
    const readVerified=async()=>({gallery:reason==='changed'?roster():g,validate:async()=>reason!=='invalid'});
    const commit=async(original,next,check)=>{await check();calls.push('write')};
    await assert.rejects(approveBatch({admin,items:[a],readVerified,commit,expected:g}));
    assert.deepEqual(calls,reason==='revoked'?['check','release']:['release']);
  }
});

test('저장 후 승인 응답 유실은 예약을 되돌리거나 자동으로 다시 저장하지 않음',async()=>{
  const g=roster(),a=await item(g,'TESTA',1),calls=[];
  const admin={binding,review:async()=>({batch:id()}),async finish(action){
    calls.push(action);if(action==='approve')throw Error('offline');
  }};
  const readVerified=async()=>({gallery:g,validate:async()=>true});
  const commit=async(original,next,check)=>{await check();calls.push('write')};
  await assert.rejects(approveBatch({admin,items:[a],readVerified,commit,expected:g}),/저장/);
  assert.deepEqual(calls,['check','write','approve']);
});

test('저장 여부가 불확실할 때 예약을 즉시 풀지 않는다',async()=>{
  const g=roster(),a=await item(g,'TESTA',1),calls=[];
  const admin={binding,review:async()=>({batch:id()}),async finish(action){calls.push(action)}};
  const readVerified=async()=>({gallery:g,validate:async()=>true});
  const commit=async(original,next,check)=>{await check();throw Object.assign(Error('unknown'),{uncertain:true})};
  await assert.rejects(approveBatch({admin,items:[a],readVerified,commit,expected:g}),{uncertain:true});
  assert.deepEqual(calls,['check']);
});

test('서로 다른 신규 후보가 이름만 같으면 자동으로 같은 회원으로 합치지 않는다',async()=>{
  const g=roster();
  await rejectPlan(g,[await item(g,'TESTC',1),await item(g,'TESTC',2)]);
});
