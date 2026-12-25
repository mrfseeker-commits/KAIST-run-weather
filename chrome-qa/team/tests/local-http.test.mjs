import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {startDemo} from '../server/demo.mjs';
import {ownerCredential,controller,error} from '../yeomyeong/team-client.mjs';
import {openStaff} from '../yeomyeong/staff-session.mjs';
import {matchFaces} from '../yeomyeong/core.mjs';
import * as V from '../yeomyeong/vault.mjs';
import * as Drive from '../yeomyeong/drive.mjs';
const req=globalThis.fetch;
async function local(url,path,fields,origin=new URL(url).origin){
  assert.equal(new URL(url).hostname,'127.0.0.1');
  const r=await req(new URL(path,url),{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(fields),redirect:'error'});
  assert.equal(r.headers.get('cache-control'),'no-store');
  return r.json();
}
const device=async demo=>{
  const file=readFileSync(demo.ownerFile,'utf8');
  const owner=await ownerCredential(file);
  const api=url=>async b=>{
    const r=await local(url,'api/team',b);
    if(!r.ok)throw error(r.code);
    return r;
  };
  const admin=controller(owner,api(demo.owner));
  let gallery=null,locked=false;
  const staff=openStaff({events:{},send:api(demo.staff),store:{async load(){},async clear(){},async save(){}},
    onRoster(g){gallery=g;locked=false},onLock(){gallery=null;locked=true},onStatus(){}});
  const fromDrive=async()=>{
    const {pair}=await local(demo.owner,'api/demo-init',{token:owner.token});
    const key=await Drive.pair(pair);
    const snapshot=await Drive.download(key);
    return {gallery:snapshot.remote,validate:async()=>snapshot.rev===(await Drive.download(key)).rev};
  };
  return {owner,admin,staff,fromDrive,get gallery(){return gallery},get locked(){return locked}};
};
async function fixture(t){
  const d=await startDemo();
  t.after(()=>{globalThis.fetch=req;d.close()});
  globalThis.fetch=(path,options)=>{
    assert.equal(path,'/api/personal-drive');
    return req(new URL(path,d.owner),{...options,headers:{...options.headers,Origin:new URL(d.owner).origin}});
  };
  const x=await device(d);
  t.after(()=>x.staff.stop());
  return {d,x};
}
test('HTTP · 운영진 페이지에는 개인 동기화와 관리자 자원이 없음',async t=>{
  const {d}=await fixture(t);
  for(const origin of [d.owner,d.staff]){
    const r=await req(origin);assert.equal(r.status,200);
    const html=await r.text();
    assert.ok(html.includes("connect-src 'self';"));
    assert.ok(html.includes('가상 자료 전용'));
    const seen=new Set();
    async function module(path){
      const url=new URL(path,origin);if(seen.has(url.href))return;seen.add(url.href);
      assert.equal(url.origin,new URL(origin).origin);
      const r=await req(url);assert.equal(r.status,200,path);
      const source=await r.text();assert.ok(!source.includes('script.google.com'),path);
      for(const [,child] of source.matchAll(/from ['"](\.\/[^'"]+)['"]/g))await module(child);
    }
    await module(html.match(/<script type="module" src="([^"]+)"/)[1]);
    assert.ok(seen.size>=7);
  }
  for(const path of ['team-client.mjs','drive.mjs','vault.mjs','owner-ui.mjs','demo-owner.html','Demo_Owner.json','team.sqlite','../.git/config'])
    assert.equal((await req(new URL(path,d.staff))).status,404);
  assert.equal((await local(d.staff,'api/team',{op:'list',token:'a'.repeat(64)},new URL(d.owner).origin)).code,'denied');
});
test('HTTP · 가상 Drive 저장, 초대, 인식, 수정과 삭제, 모의 게시, 회수',async t=>{
  const {d,x}=await fixture(t);
  const {pair}=await local(d.owner,'api/demo-init',{token:x.owner.token});
  const key=await Drive.pair(pair);
  const vec=Array.from({length:128},(_,i)=>Number(i===3));
  let g=V.addSample(V.createGallery(),'가상회원가',vec);
  let rev=await Drive.upload(key,'',g);
  const file=await x.admin.invite('가상기기',x.fromDrive);
  await x.staff.start();await x.staff.redeem(JSON.stringify(file));
  assert.deepEqual(matchFaces([{vec}],x.gallery),['가상회원가']);
  const proof=x.staff.proof();
  const api=(action,fields,p=x.staff.proof())=>local(d.staff,'api/cafe',{action,fields,proof:p});
  const begin=await api('begin',{});
  assert.ok(begin.ok);
  const {session}=await api('login',{state:begin.state,proof:begin.proof,code:'SIMULATION'});
  assert.ok(session);
  const title='가상 훈련',body='참석 가상회원가',photo='/9j/2Q==';
  const digest=createHash('sha256').update(JSON.stringify([title,body,photo])).digest('hex');
  const plan=await api('prepare',{session,digest});
  const payload={ticket:plan.ticket,confirmed:true,session,club:30488045,board:17,visibility:'members',title,body,photo};
  assert.equal((await api('publish',{...payload,confirmed:false})).ok,false);
  assert.equal((await api('publish',payload)).ok,true);
  assert.equal((await api('publish',payload)).ok,false);
  g=await V.clearFace(g,'가상회원가');rev=await Drive.upload(key,rev,g);
  await x.admin.publish(x.fromDrive);await x.staff.refresh();
  assert.deepEqual(matchFaces([{vec}],x.gallery),['']);assert.deepEqual(x.gallery.choices,['가상회원가']);
  assert.equal((await api('prepare',{session,digest},proof)).ok,false);
  g=await V.removeMember(g,'가상회원가');await Drive.upload(key,rev,g);
  await x.admin.publish(x.fromDrive);await x.staff.refresh();assert.equal(x.gallery.choices.length,0);
  const last=x.staff.proof();await x.admin.revoke(file.id,(await x.admin.list()).version);
  assert.equal((await api('prepare',{session,digest},last)).ok,false);
  assert.equal(await x.staff.refresh(),false);assert.equal(x.gallery,null);assert.ok(x.locked);
  assert.deepEqual(d.stats(),{writes:3,posts:1});
});
