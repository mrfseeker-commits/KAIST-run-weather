import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,hkdfSync} from 'node:crypto';
import {matchFaces} from '../inputs/yeomyeong/core.mjs';
import {randomHex,deriveKey,project,asGallery,tagFor,sealBox,openBox} from '../yeomyeong/team-codec.mjs';

const vec=k=>Array.from({length:128},(_,i)=>Number(i===k));
const fixture=()=>({
  choices:['Z','M','NoRef'],
  references:{M:[vec(0),vec(1),vec(2)],Z:[vec(3)],removed:[vec(8)]},
  members:[{id:'private',name:'M',added:[{date:'2030-01-01',vec:vec(4)}]}],
  samples:{M:900},history:{names:['removed']},dates:['2030-01-01'],auth:'do-not-copy'
});
const model='sface-2021dec', master=randomHex(), id=randomHex(16);
const minimal=project(fixture()), key=await deriveKey(master,id), tag=await tagFor(master,minimal);
const failure={code:'team_data'};

test('codec | projection allowlist and detached vectors',()=>{
  const g=fixture();
  Object.defineProperty(g,'members',{get(){throw Error('owner-only field accessed')}});
  const p=project(g);
  g.references.M[0][0]=0;
  assert.deepEqual(p,{model,rows:[
    {name:'M',refs:[vec(0),vec(1),vec(2)]},{name:'NoRef',refs:[]},{name:'Z',refs:[vec(3)]}
  ]});
  assert.equal(project({choices:['  A  B  '],references:{}}).rows[0].name,'A B');
});
test('codec | frozen recognition view works with the original matchFaces',()=>{
  const p=project(fixture()),g=asGallery(p);
  assert.equal(Object.getPrototypeOf(g.references),null);
  assert.equal(Object.getPrototypeOf(g.samples),null);
  assert.deepEqual(g.choices,['M','NoRef','Z']);
  assert.equal(g.samples.M,3);assert.equal(g.threshold,.45);assert.equal(g.margin,.07);
  assert.deepEqual(g.dates,[]);assert.ok(!Object.hasOwn(g.references,'NoRef'));
  const faces=[2,3,1,4,8].map(k=>({vec:vec(k)}));
  assert.deepEqual(matchFaces(faces,g),['M','Z','','','']);
  assert.deepEqual(matchFaces(faces,g),matchFaces(faces,{references:{M:fixture().references.M,Z:[vec(3)]}}));
  assert.throws(()=>{g.references.M[0][0]=0},TypeError);
  assert.throws(()=>{g.choices.push('X')},TypeError);
  p.rows[0].refs[0][0]=0;assert.equal(g.references.M[0][0],1);
});
test('codec | per-reader HKDF and canonical HMAC match Node independent APIs',async()=>{
  assert.match(key,/^[0-9a-f]{64}$/);assert.match(tag,/^[0-9a-f]{64}$/);
  const raw=Buffer.from(master,'hex');
  const expected=hkdfSync('sha256',raw,Buffer.from(id,'hex'),'yeomyeong/team/reader/v1',32);
  assert.equal(key,Buffer.from(expected).toString('hex'));
  assert.notEqual(key,await deriveKey(master,randomHex(16)));
  assert.equal(tag,createHmac('sha256',raw).update(JSON.stringify(minimal)).digest('hex'));
  assert.equal(tag,await tagFor(master,{rows:[...minimal.rows].reverse(),model}));
  assert.notEqual(tag,await tagFor(master,{model,rows:[]}));
});
test('codec | exact round trip, unique IVs, and empty roster',async()=>{
  const v=vec(0);v[0]=Math.sqrt(.5);v[1]=-Math.sqrt(.5);v[21]=1e-27;
  for(const p of [minimal,{model,rows:[]},{model,rows:[{name:'가상1',refs:[v]}]}]){
    const t=await tagFor(master,p),box=await sealBox(key,id,1,t,p);
    assert.notEqual(box,await sealBox(key,id,1,t,p));
    assert.equal(Buffer.from(box,'base64').toString('base64'),box);
    assert.deepEqual(await openBox(key,id,1,t,box),p);
  }
});
test('codec | wrong key, context, sequence and damaged data are rejected',async()=>{
  const box=await sealBox(key,id,5,tag,minimal),broken=Buffer.from(box,'base64');
  broken[13]^=1;
  for(const args of [
    [randomHex(),id,5,tag,box],[key,randomHex(16),5,tag,box],[key,id,6,tag,box],
    [key,id,5,randomHex(),box],[key,id,5,tag,broken.toString('base64')],
    [key,id,5,tag,box.slice(4)],[key,id,5,tag,box+'    '],[key,id,5,tag,'A'.repeat(3000004)]
  ])await assert.rejects(openBox(...args),failure);
});
test('codec | invalid names, duplicate names, vector limits and extra fields rejected',()=>{
  for(const bad of [
    {model:'other',rows:[]},{model,rows:[],history:{}},{model,rows:[{name:'M',refs:[],id:'private'}]},
    {model,rows:[{name:'M1',refs:[]},{name:'m 1',refs:[]}]},
    {model,rows:Array.from({length:1501},(_,i)=>({name:'M'+i,refs:[]}))},
    ...['prototype','constructor','미등록','M\u202e',' ','M|X','Z'.repeat(49)].map(name=>({model,rows:[{name,refs:[]}]})),
    ...[[vec(0),vec(1),vec(2),vec(3)],[vec(0).slice(1)],[Array(128).fill(0)],[Array(128).fill(NaN)]]
      .map(refs=>({model,rows:[{name:'M',refs}]}))
  ])assert.throws(()=>asGallery(bad),failure);
});
test('codec | key, sequence and encoded size limits',async()=>{
  for(const bad of [-1,0,1.5,65537])assert.throws(()=>randomHex(bad),failure);
  await assert.rejects(deriveKey(master,id.slice(2)),failure);
  await assert.rejects(deriveKey('private',id),failure);
  for(const bad of [-1,0,1.5,Number.MAX_SAFE_INTEGER+1,'1'])
    await assert.rejects(sealBox(key,id,bad,tag,minimal),failure);
  const v=Array(128).fill(1/Math.sqrt(128));
  const large={model,rows:Array.from({length:350},(_,i)=>({name:'S'+i,refs:[v,v,v]}))};
  await assert.rejects(sealBox(key,id,1,tag,large),failure);
});
