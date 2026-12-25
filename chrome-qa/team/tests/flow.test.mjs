// node --test tests/flow.test.mjs  (Node 24)
// Actual owner controller, scoped reader sessions, codec, recognition and
// SQLite relay. All identities, data, requests, clocks and stores are isolated.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join as pathJoin} from 'node:path';
import {initOwner,createService} from '../server/service.mjs';
import {controller,ownerCredential,error} from '../yeomyeong/team-client.mjs';
import {randomHex} from '../yeomyeong/team-codec.mjs';
import {openStaff} from '../yeomyeong/staff-session.mjs';
import * as V from '../inputs/yeomyeong/vault.mjs';
import {matchFaces} from '../inputs/yeomyeong/core.mjs';

const vec=i=>Array.from({length:128},(_,j)=>Number(i===j));
const fixture=()=>V.addSample(V.addMember(V.createGallery(),'TestOnlyName'),'TestOnlyFace',vec(1));
const names=(d,...want)=>assert.deepEqual([...d.roster.choices].sort(),want.sort());
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(ok){
  const end=Date.now()+2500;
  while(!ok()){if(Date.now()>end)assert.fail('event timeout');await tick()}
}
function isolatedStore(){
  let item=null;
  return {
    async save(x){item=structuredClone(x)},
    async load(){return structuredClone(item)},
    async clear(){item=null}
  };
}
async function setup(t){
  const dir=mkdtempSync(pathJoin(tmpdir(),'ym-flow-')),database=pathJoin(dir,'relay.sqlite');
  const secret=randomHex(),ownerFile=JSON.stringify({type:'ym-owner-v1',secret});
  const credential=await ownerCredential(ownerFile);
  let now=1800000000000;
  const clock=()=>now;
  assert.equal(initOwner(database,credential.token).ok,true);
  const relay=createService({database,now:clock}),sessions=[];
  t.after(()=>{for(const s of sessions)s.stop();relay.close();rmSync(dir,{recursive:true,force:true})});
  const logs=[],forbidden=[secret,'TestOnlyFace','TestOnlyName','"references"','"members"','"history"','"key"'];
  const send=label=>async body=>{
    const wire=JSON.stringify(body);
    // Store only the request operation, caller and known version in traces.
    logs.push({label,op:body.op,known:body.known,leak:forbidden.some(s=>wire.includes(s))});
    const response=relay.dispatch(JSON.parse(wire));
    if(!response.ok)throw error(response.code);
    return structuredClone(response);
  };
  t.after(()=>assert.equal(logs.some(e=>e.leak),false,'unexpected private field on relay'));
  const state={gallery:fixture(),advance:ms=>{now+=ms}};
  const verified=async()=>{
    const gallery=state.gallery;
    await V.assertLive(gallery);
    return {gallery,validate:async()=>gallery===state.gallery};
  };
  const admins=await Promise.all(['A','B','C'].map(async label=>{
    const ownStore=isolatedStore();
    await ownStore.save(await ownerCredential(ownerFile));
    return controller(await ownStore.load(),send(label));
  }));
  async function device(label,store=isolatedStore()){
    const events=new EventTarget(),doc=new EventTarget(),transmit=send(label);
    const d={events,doc,store,roster:null,updates:0,blocked:false,hook:null,
      emit:name=>events.dispatchEvent(new Event(name))};
    const session=openStaff({
      events,doc,store,clock,
      send:async body=>{
        if(d.blocked)throw error('offline');
        const response=await transmit(body);
        return d.hook?d.hook(body,response):response;
      },
      onRoster:(g,seq)=>{d.roster=g;d.seq=seq;d.updates++},
      onLock:()=>{d.roster=null},
      onStatus:message=>{d.status=message}
    });
    sessions.push(session);
    Object.assign(d,session);
    d.started=await session.start();
    return d;
  }
  const invite=async(owner,label)=>{
    const file=await owner.invite(label,verified);
    forbidden.push(file.key);
    return JSON.stringify(file);
  };
  const join=async(owner,label)=>{
    const file=await invite(owner,label),d=await device(label);
    await d.redeem(file);d.file=file;return d;
  };
  const count=(op,label)=>logs.filter(e=>e.op===op&&(!label||e.label===label)).length;
  return {state,admins,verified,invite,device,join,count,logs,relay};
}

test('flow | one owner on three devices distributes independent read-only rosters',async t=>{
  const {admins:[a,b,c],join,state,verified}=await setup(t);
  const x=await join(a,'reader1'),y=await join(b,'reader2'),z=await join(c,'reader3');
  const stores=await Promise.all([x,y,z].map(d=>d.store.load()));
  for(const k of ['id','token','key'])assert.equal(new Set(stores.map(s=>s[k])).size,3);
  for(const item of stores)assert.deepEqual(Object.keys(item).sort(),['id','key','seq','tag','token']);
  for(const client of [a,b,c])assert.equal((await client.list()).devices.filter(i=>i.active).length,3);
  state.gallery=V.addMember(state.gallery,'TestOnlyAdded');
  assert.equal((await b.publish(verified)).count,3);
  for(const r of [x,y,z]){
    assert.ok(await r.refresh());names(r,'TestOnlyAdded','TestOnlyName','TestOnlyFace');
    assert.deepEqual(matchFaces([{vec:vec(1)}],r.roster),['TestOnlyFace']);
    assert.ok(Object.isFrozen(r.roster.references.TestOnlyFace[0]));
  }
  assert.equal(x.seq,y.seq);assert.equal(y.seq,z.seq);
});
test('flow | rename, update face, delete sample, remove member, publish empty roster',async t=>{
  const {admins:[a,b,c],join,state,verified}=await setup(t);
  const x=await join(a,'reader1'),y=await join(a,'reader2');
  const original=state.gallery.members.find(p=>p.name==='TestOnlyFace').added[0].id;
  state.gallery=await V.renameMember(state.gallery,'TestOnlyFace','TestOnlyRenamed');
  state.gallery=V.addSample(state.gallery,'TestOnlyRenamed',vec(2));
  await b.publish(verified);await x.refresh();
  names(x,'TestOnlyRenamed','TestOnlyName');
  const ref=x.roster.references.TestOnlyRenamed[0];
  assert.ok(ref[1]>0&&ref[2]>0);assert.equal(x.roster.references.TestOnlyRenamed.length,1);
  state.gallery=await V.removeSample(state.gallery,'TestOnlyRenamed',original);
  await c.publish(verified);await x.refresh();
  assert.deepEqual(matchFaces([{vec:vec(1)},{vec:vec(2)}],x.roster),['','TestOnlyRenamed']);
  state.gallery=await V.clearFace(state.gallery,'TestOnlyRenamed');
  await a.publish(verified);await x.refresh();
  assert.deepEqual(Object.keys(x.roster.references),[]);
  state.gallery=await V.removeMember(state.gallery,'TestOnlyRenamed');
  await b.publish(verified);await x.refresh();names(x,'TestOnlyName');
  state.gallery=await V.removeMember(state.gallery,'TestOnlyName');
  await c.publish(verified);
  for(const d of [x,y]){assert.ok(await d.refresh());names(d);assert.deepEqual(Object.keys(d.roster.references),[])}
});
test('flow | revocation is scoped, old invite unusable, a fresh invite rejoins',async t=>{
  const {admins:[a,b,c],join,device,invite,relay}=await setup(t);
  const x=await join(a,'reader1'),y=await join(a,'reader2');
  const reused=await device('reader3');
  await assert.rejects(reused.redeem(x.file),{code:'denied'});
  const old=x.proof();
  await b.revoke(old.id,(await b.list()).version);
  assert.equal(await x.refresh(),false);assert.equal(x.roster,null);assert.equal(await x.store.load(),null);
  assert.equal(x.isActive(),false);assert.throws(()=>x.proof(),{code:'denied'});
  assert.equal(relay.dispatch({op:'read',id:old.id,token:old.token,known:0}).code,'denied');
  assert.equal(await y.refresh(),true);
  await assert.rejects(x.redeem(x.file),{code:'denied'});
  await x.redeem(await invite(c,'reader1 again'));assert.notEqual(x.proof().id,old.id);
  names(x,'TestOnlyName','TestOnlyFace');
});
test('flow | device token cannot administer, publish, or read a different device',async t=>{
  const {admins:[a],join,relay}=await setup(t);
  const x=await join(a,'reader1'),y=await join(a,'reader2');
  const {token}=x.proof(),id=y.proof().id,{version}=await a.list();
  for(const req of [{op:'list'},{op:'read',id,known:0},{op:'revoke',id,expected:version},
      {op:'publish',expected:version,tag:randomHex(),items:[]}]){
    const response=relay.dispatch({...req,token});
    assert.deepEqual(response,{ok:false,code:'denied'});
  }
  assert.equal((await a.list()).version,version);assert.ok(await y.refresh());
});
test('flow | invite expires after 15 minutes and no longer participates in publishing',async t=>{
  const {admins:[a,b],device,invite,state,verified,count}=await setup(t);
  const file=await invite(a,'unused'),x=await device('reader1');
  state.advance(15*60*1000);
  await assert.rejects(x.redeem(file),{code:'denied'});
  assert.equal(x.roster,null);assert.equal((await b.list()).devices.length,0);
  const writes=count('publish');assert.equal((await b.publish(verified)).count,0);assert.equal(count('publish'),writes);
});
test('flow | offline lock, skipped updates, online full read, reload, disconnect',async t=>{
  const {admins:[a,b],join,device,state,verified,logs}=await setup(t);
  const x=await join(a,'reader1');x.blocked=true;x.emit('offline');
  assert.equal(x.roster,null);assert.equal(x.isActive(),false);
  assert.equal(await x.refresh(),false);assert.ok(await x.store.load());
  state.gallery=await V.removeMember(state.gallery,'TestOnlyFace');await b.publish(verified);
  x.blocked=false;x.emit('online');await until(()=>x.isActive());
  assert.equal(logs.at(-1).known,0);names(x,'TestOnlyName');
  x.stop();const y=await device('reader1',x.store);
  assert.ok(y.started);names(y,'TestOnlyName');assert.equal(logs.at(-1).known,0);
  await y.disconnect();assert.equal(await y.store.load(),null);assert.equal(y.roster,null);
  y.emit('online');await tick();assert.equal(y.isActive(),false);
});
test('flow | stale lower sequence never restores previously removed members',async t=>{
  const {admins:[a,b],join,state,verified}=await setup(t);
  const x=await join(a,'reader1');
  let previous;
  x.hook=(_request,response)=>{previous=structuredClone(response);return response};
  x.emit('offline');assert.ok(await x.refresh());assert.ok(previous.box);
  x.hook=null;
  state.gallery=await V.removeMember(state.gallery,'TestOnlyFace');await b.publish(verified);
  assert.ok(await x.refresh());names(x,'TestOnlyName');const high=x.seq;
  x.hook=()=>previous;
  assert.equal(await x.refresh(),false);assert.equal(x.roster,null);
  assert.equal((await x.store.load()).seq,high);
  x.hook=null;assert.ok(await x.refresh());names(x,'TestOnlyName');
});
test('flow | delayed response cannot reopen roster after pagehide or disconnect',async t=>{
  const {admins:[a],join}=await setup(t);
  const x=await join(a,'reader1');
  for(const mode of ['pagehide','disconnect']){
    x.emit('offline');
    const pending=Promise.withResolvers(),sent=Promise.withResolvers();
    x.hook=async(_body,response)=>{sent.resolve();await pending.promise;return response};
    const job=x.refresh();await sent.promise;
    if(mode==='pagehide')x.emit('pagehide');else await x.disconnect();
    pending.resolve();assert.equal(await job,false);assert.equal(x.roster,null);assert.equal(x.isActive(),false);
    x.hook=null;
    if(mode==='pagehide'){x.emit('pageshow');await until(()=>x.isActive())}
  }
});
test('flow | unchanged publishes, concurrent refreshes and hidden tabs do not loop',async t=>{
  const {admins,join,verified,count}=await setup(t);
  const x=await join(admins[0],'reader1'),writes=count('publish'),reads=count('read');
  for(let i=0;i<9;i++)assert.equal((await admins[i%3].publish(verified)).same,true);
  assert.equal(count('publish'),writes);
  const jobs=Array.from({length:25},()=>x.refresh());
  assert.ok((await Promise.all(jobs)).every(Boolean));
  assert.equal(count('read'),reads+1);assert.equal(x.updates,1);
  x.doc.hidden=true;x.doc.dispatchEvent(new Event('visibilitychange'));x.emit('online');await tick();
  assert.equal(count('read'),reads+1);
  x.doc.hidden=false;x.doc.dispatchEvent(new Event('visibilitychange'));await tick();
  assert.equal(count('read'),reads+2);assert.equal(count('publish'),writes);
});
test('flow | two owner devices racing cannot overwrite a newer publication',async t=>{
  const {admins:[a,b,c],join,state,verified}=await setup(t);
  const x=await join(a,'reader1');
  state.gallery=V.addMember(state.gallery,'Pending');
  const hold=Promise.withResolvers(),entered=Promise.withResolvers();
  const slow=b.publish(async()=>{
    const snapshot=state.gallery;entered.resolve();await hold.promise;
    return {gallery:snapshot,validate:async()=>true};
  });
  await entered.promise;
  state.gallery=await V.removeMember(state.gallery,'TestOnlyFace');
  const latest=await c.publish(verified);hold.resolve();
  await assert.rejects(slow,{code:'conflict'});assert.equal((await b.list()).version,latest.version);
  assert.ok(await x.refresh());names(x,'TestOnlyName','Pending');
});
test('flow | changed source prevents upload and cleans up unusable invitation',async t=>{
  const {admins:[a,b],join,state,count}=await setup(t);
  const x=await join(a,'reader1'),writes=count('publish');
  state.gallery=V.addMember(state.gallery,'NotVerified');
  const stale=async()=>({gallery:state.gallery,validate:async()=>false});
  await assert.rejects(b.publish(stale),{code:'changed'});
  await assert.rejects(b.invite('new reader',stale),{code:'changed'});
  assert.equal(count('publish'),writes);assert.equal((await a.list()).devices.length,1);
  assert.ok(await x.refresh());names(x,'TestOnlyName','TestOnlyFace');
});
test('flow | read lease expires and requires a fresh full roster before proof',async t=>{
  const {admins:[a],join,state,logs}=await setup(t);
  const x=await join(a,'reader1');
  state.advance(45001);assert.equal(x.isActive(),false);assert.throws(()=>x.proof(),{code:'denied'});
  assert.ok(await x.refresh());assert.equal(logs.at(-1).known,0);assert.ok(x.isActive());
});
