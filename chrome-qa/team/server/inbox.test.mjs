// Only temporary databases and synthetic keys/ciphertext. No HTTP sockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createService,initOwner} from './service.mjs';

const hex=(n=32)=>randomBytes(n).toString('hex');
const box=(bytes=120)=>randomBytes(bytes).toString('base64');
const ok={ok:true},err=code=>({ok:false,code});
const denied=err('denied'),conflict=err('conflict'),invalid=err('invalid'),limit=err('limit');
const day=86400000;

function fixture(t,count=2){
  const tmp=mkdtempSync(join(tmpdir(),'ym-queue-')),database=join(tmp,'mock.sqlite');
  const owner=hex();
  let clock=1000;
  assert.equal(initOwner(database,owner).ok,true);
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const open=()=>{
    const service=createService({database,now:()=>clock});
    t.after(()=>service.close());
    return service;
  };
  const svc=open(),request=svc.dispatch;
  const admin=(op,rest={})=>request({op,token:owner,...rest});
  const version=()=>admin('list').version;
  const devices=Array.from({length:count},(_,i)=>({id:hex(16),label:'기기'+i,invite:hex(),token:hex()}));
  for(const {id,label,invite} of devices){
    assert.equal(admin('invite',{id,label,invite,expected:version()}).ok,true);
  }
  const publish=()=>{
    const r=admin('publish',{expected:version(),tag:hex(),items:devices.map(({id})=>({id,box:box()}))});
    assert.equal(r.ok,true);
    for(const d of devices)d.seq=r.version;
  };
  publish();
  for(const d of devices){
    assert.equal(request({op:'redeem',id:d.id,token:d.invite,newToken:d.token}).ok,true);
  }
  function proposal({id,token,seq}=devices[0]){
    return {op:'propose',id,token,seq,rid:hex(16),box:box()};
  }
  function submit(device){
    const p=proposal(device);
    assert.deepEqual(request(p),ok);return p.rid;
  }
  const inbox=()=>admin('inbox');
  const review=(action,...rids)=>admin('review',{rids,action});
  const reserve=(...ids)=>{
    const r=review('reserve',...ids);
    assert.equal(r.ok,true);assert.match(r.batch,/^[0-9a-f]{32}$/);return r.batch;
  };
  const finish=(batch,action='approve')=>admin('finish',{batch,action});
  const inspect=fn=>{
    const db=new DatabaseSync(database);
    try{return fn(db)}finally{db.close()}
  };
  const countStored=()=>inspect(db=>db.prepare('SELECT COUNT(*) AS n FROM team_inbox WHERE box IS NOT NULL').get().n);
  return {svc,open,owner,request,devices,proposal,submit,version,publish,admin,inbox,review,reserve,finish,
    inspect,countStored,advance:ms=>clock+=ms};
}

test('기기 입력 권한과 검토 권한 분리, 현재 스냅샷에만 제출 가능',t=>{
  const a=fixture(t),[x,y]=a.devices,p=a.proposal();
  for(const token of [a.owner,x.invite,y.token,hex()])assert.deepEqual(a.request({...p,token}),denied);
  assert.deepEqual(a.request({...p,id:y.id}),denied);
  for(const op of ['inbox','review','finish'])assert.deepEqual(a.request({op,token:x.token}),denied);
  assert.deepEqual(a.request({...p,member:'가상회원'}),invalid);
  assert.deepEqual(a.request({...p,seq:0}),invalid);
  assert.deepEqual(a.request({...p,seq:x.seq+1}),conflict);
  assert.deepEqual(a.request({...p,rid:'X'.repeat(32)}),invalid);
  a.publish();assert.deepEqual(a.request(p),conflict);
  assert.deepEqual(a.inbox(),{ok:true,items:[],history:[]});
});

test('중복 제출과 표본 크기 검증, 팀 버전과 명단 불변',t=>{
  const a=fixture(t),[x,y]=a.devices,v=a.version(),p=a.proposal();
  const read=()=>a.request({op:'read',id:x.id,token:x.token,known:0});
  const before=read();
  for(const bad of ['','abc',box(25),box(28),'a'.repeat(37)+'B=='])assert.deepEqual(a.request({...p,box:bad}),invalid);
  assert.deepEqual(a.request({...p,box:box(75001)}),limit);
  assert.deepEqual(a.request(p),ok);
  a.advance(20);assert.deepEqual(a.request(p),ok);
  assert.deepEqual(a.request({...p,box:box()}),conflict);
  assert.deepEqual(a.request({...a.proposal(y),rid:p.rid}),conflict);
  assert.deepEqual(a.inbox(),{ok:true,history:[],items:[{id:x.id,rid:p.rid,label:x.label,seq:x.seq,
    box:p.box,created:1000,expires:1000+30*day,status:'pending'}]});
  assert.deepEqual(a.request({...a.proposal(),box:box(75000)}),ok);
  assert.deepEqual(a.review('reject',p.rid),ok);
  assert.deepEqual(a.request(p),conflict);
  assert.deepEqual(a.inbox().history,[{rid:p.rid,status:'rejected',at:1020}]);
  assert.equal(a.version(),v);assert.deepEqual(read(),before);
});

test('복수 선택은 전부 반영하거나 모두 보존, 다중 연결의 중복 예약 방지',t=>{
  const a=fixture(t),v=a.version(),b=a.open();
  const x=a.submit(),y=a.submit(),z=a.submit();
  assert.deepEqual(a.review('hold'),invalid);
  assert.deepEqual(a.review('reserve',x,x),invalid);
  assert.deepEqual(a.review('reject',x,hex(16)),conflict);
  assert.deepEqual(a.review('hold',x),ok);
  assert.deepEqual(a.review('hold',y,x),conflict);
  const batch=a.reserve(x,y);
  for(const action of ['reserve','reject','hold']){
    assert.deepEqual(b.dispatch({op:'review',token:a.owner,action,rids:[z,x]}),conflict);
  }
  assert.deepEqual(a.finish(batch,'check'),ok);
  assert.deepEqual(a.finish(batch,'check'),ok);
  assert.deepEqual(a.inbox().items.map(d=>d.status).sort(),['pending','reserved','reserved']);
  assert.deepEqual(a.finish(batch,'release'),ok);
  assert.deepEqual(a.finish(batch,'release'),ok);
  assert.deepEqual(a.finish(batch,'approve'),conflict);
  assert.deepEqual(a.finish(batch,'check'),conflict);
  assert.equal(a.inbox().items.find(p=>p.rid===x).status,'held');
  const active=a.reserve(y,x);
  assert.deepEqual(a.finish(active),ok);
  assert.deepEqual(a.finish(active),ok);
  assert.deepEqual(a.finish(active,'release'),conflict);
  assert.equal(a.countStored(),1);
  assert.equal(a.inbox().history.length,2);
  for(const h of a.inbox().history)assert.deepEqual(h,{rid:h.rid,status:'approved',at:1000});
  assert.equal(a.version(),v);
});

test('2분 예약이 끝나면 검증과 확정 불가, 이전 상태 복귀, 이전 요청 재사용 차단',t=>{
  const a=fixture(t),x=a.submit(),y=a.submit();
  a.review('hold',x);const batch=a.reserve(x,y);
  a.advance(119999);assert.deepEqual(a.finish(batch,'check'),ok);
  a.advance(1);
  assert.deepEqual(a.finish(batch,'check'),conflict);
  assert.deepEqual(a.finish(batch),conflict);
  assert.deepEqual(a.inbox().items.map(p=>p.status).sort(),['held','pending']);
  const next=a.reserve(x,y);
  assert.deepEqual(a.finish(batch,'release'),conflict);
  assert.deepEqual(a.finish(next),ok);
});

test('권한 회수 시 암호문 즉시 삭제 및 묶음 전체 취소, 타 기기 요청 보존',t=>{
  const a=fixture(t),[x,y]=a.devices,v=a.version();
  const one=a.submit(x),two=a.submit(y),three=a.submit(x);
  a.review('hold',two);const batch=a.reserve(one,two);
  assert.equal(a.admin('revoke',{id:x.id,expected:v}).ok,true);
  assert.equal(a.countStored(),1);
  assert.deepEqual(a.finish(batch,'check'),conflict);
  assert.deepEqual(a.finish(batch),conflict);
  assert.deepEqual(a.request(a.proposal(x)),denied);
  assert.deepEqual(a.review('reserve',one),conflict);
  assert.deepEqual(a.inbox().items.map(p=>[p.rid,p.status]),[[two,'held']]);
  assert.deepEqual(a.inbox().history.map(p=>p.rid).sort(),[one,three].sort());
  assert.ok(a.inbox().history.every(h=>h.status==='revoked'));
  assert.equal(a.version(),v+1);
});

test('30일 보관 기한이 지나면 보류와 예약도 폐기, 한 건만 만료돼도 묶음 확정 불가',t=>{
  const a=fixture(t),v=a.version(),x=a.submit(),y=a.submit(),z=a.submit();
  a.review('hold',x);a.advance(30*day-1000);
  const other=a.submit();const batch=a.reserve(z,other);a.advance(1000);
  assert.deepEqual(a.finish(batch,'check'),conflict);
  assert.deepEqual(a.finish(batch),conflict);
  assert.deepEqual(a.review('hold',x,y),conflict);
  assert.deepEqual(a.inbox().items.map(p=>p.rid),[other]);
  assert.ok(a.inbox().history.every(h=>h.status==='expired'));
  assert.equal(a.inbox().history.length,3);
  assert.equal(a.countStored(),1);assert.equal(a.version(),v);
  a.advance(30*day);assert.deepEqual(a.inbox().history,[{rid:other,status:'expired',at:1000+60*day}]);
});

test('유휴 상태에서도 정리 타이머가 보류 요청을 제거',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const a=fixture(t),x=a.submit();a.review('hold',x);
  a.advance(30*day);assert.equal(a.countStored(),1);
  t.mock.timers.tick(60000);
  assert.equal(a.countStored(),0);
});

test('재시작 후 예약과 확정 응답의 멱등성 유지',t=>{
  const a=fixture(t),rid=a.submit(),batch=a.reserve(rid);a.svc.close();
  const req={op:'finish',token:a.owner,batch,action:'approve'};
  const b=a.open();assert.deepEqual(b.dispatch(req),ok);b.close();
  const c=a.open();assert.deepEqual(c.dispatch(req),ok);
  assert.deepEqual(c.dispatch({op:'inbox',token:a.owner}),{ok:true,items:[],
    history:[{rid,status:'approved',at:1000}]});
});

test('처리 중 저장소 오류 시 결정 이력과 암호문 모두 롤백',t=>{
  const a=fixture(t),x=a.submit(),y=a.submit(),batch=a.reserve(x,y);
  a.inspect(db=>db.exec(`CREATE TRIGGER block_review BEFORE DELETE ON team_inbox
    WHEN OLD.rid='${y}' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;`));
  assert.deepEqual(a.finish(batch),err('internal'));
  assert.equal(a.countStored(),2);assert.equal(a.inbox().history.length,0);
  assert.deepEqual(a.finish(batch,'check'),ok);
  a.inspect(db=>db.exec('DROP TRIGGER block_review'));
  assert.deepEqual(a.finish(batch),ok);assert.equal(a.countStored(),0);
});

test('기기별 25건, 전체 200건, 완료 이력 최신 100건',t=>{
  const a=fixture(t,9),all=[];
  for(const d of a.devices.slice(0,8)){
    for(let i=0;i<25;i++)all.push(a.submit(d));
    assert.deepEqual(a.request(a.proposal(d)),limit);
  }
  assert.deepEqual(a.request(a.proposal(a.devices[8])),limit);
  const batch=a.reserve(...all);
  assert.deepEqual(a.finish(batch),ok);
  assert.equal(a.countStored(),0);
  assert.equal(a.inbox().history.length,100);
  assert.deepEqual(a.request(a.proposal(a.devices[8])),ok);
});

test('다른 PC에서 보류로 바뀐 요청은 이전 대기 화면에서 일괄 승인하거나 반려할 수 없다',t=>{
  const f=fixture(t),rid=f.submit();
  assert.deepEqual(f.review('hold',rid),ok);
  for(const action of ['reserve','reject']){
    assert.deepEqual(f.admin('review',{rids:[rid],states:['pending'],action}),conflict);
  }
  assert.equal(f.admin('review',{rids:[rid],states:['held'],action:'reserve'}).ok,true);
});
