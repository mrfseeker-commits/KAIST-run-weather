// All credentials and vector/image fixtures are generated locally.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {sealProposal,openProposal,memberBinding,similarity,qualityScore} from '../yeomyeong/inbox-codec.mjs';

const hex=bytes=>randomBytes(bytes).toString('hex');
const header={id:hex(16),seq:8,rid:hex(16)},key=hex(32),master=hex(32);
const vec=k=>Array.from({length:128},(_,i)=>Number(i===k));
const code={code:'proposal_data'};
const jpegURL=bytes=>'data:image/jpeg;base64,'+Buffer.from(bytes).toString('base64');
function segment(marker,...data){
  const n=data.length+2;
  return [255,marker,n>>8,n&255,...data];
}
// Valid 144x144, one component, DC = 0 and EOB in each 8x8 block.
const table=[1,...Array(15).fill(0),0];
function thumbnail(width=144,height=144){
  return [255,216,
    ...segment(224,...Buffer.from('JFIF\0'),1,1,0,0,1,0,1,0,0),
    ...segment(219,0,...Array(64).fill(1)),
    ...segment(192,8,0,height,0,width,1,1,17,0),
    ...segment(196,0,...table,16,...table),
    ...segment(218,1,1,0,0,63,0),...Array(81).fill(0),255,217];
}
const sample={id:hex(16),date:'2026-12-20',vec:vec(0)};
const member={name:'TestMember',id:hex(16),base:{refs:[vec(1)],count:1},added:[sample]};
const binding=await memberBinding(master,member);
const proposal={name:member.name,binding,reason:'correct',consent:true,
  vec:vec(2),crop:jpegURL(thumbnail()),quality:72};
const seal=(patch={})=>sealProposal(key,header,{...proposal,...patch});

test('proposal | existing member and new enrolment, fresh IV for every box',async()=>{
  for(const reason of ['correct','alternate','missing','low','new']){
    const p={...proposal,reason,binding:reason==='new'?'':binding};
    const box=await seal(p);
    assert.ok(box.length<=100000);assert.equal(Buffer.from(box,'base64').toString('base64'),box);
    assert.notEqual(box,await seal(p));
    assert.deepEqual(await openProposal(key,{...header,box}),p);
  }
});
test('proposal | wrong key, changed metadata and damaged data fail closed',async()=>{
  const box=await seal(),bytes=Buffer.from(box,'base64');bytes[bytes.length-1]^=1;
  await assert.rejects(openProposal(hex(32),{...header,box}),code);
  for(const patch of [{id:hex(16)},{rid:hex(16)},{seq:header.seq+1},{seq:0},{seq:1.5},
      {id:'incomplete'},{rid:hex(32)},{box:'A'.repeat(100004)},{box:box+' '},{box:box.slice(4)},
      {box:bytes.toString('base64')}]){
    await assert.rejects(openProposal(key,{...header,box,...patch}),code);
  }
  await assert.rejects(sealProposal('abcd',header,proposal),code);
});
test('proposal | strict consent, identity, reason, shape, quality and vector bounds',async()=>{
  for(const patch of [{consent:false},{consent:1},{reason:'other'},{reason:'new'},{binding:''},
    {binding:hex(16)},{name:'Test\nName'},{name:'   '},{name:'<img>'},{name:'X'.repeat(49)},
    {vec:vec(0).slice(1)},{vec:vec(129)},{vec:Array(128).fill(NaN)},{quality:0.2},
    {quality:-1},{quality:101},{quality:'10'},{notes:'private'},{id:hex(16)}]){
    await assert.rejects(seal(patch),code);
  }
  await seal({quality:0});await seal({quality:100});
});
test('proposal | only bounded baseline 144 by 144 thumbnail JPEGs pass',async()=>{
  const jpg=thumbnail();
  const icc=Buffer.alloc(128);icc.writeUInt32BE(128);icc.write('acsp',36);
  const profile=segment(226,...Buffer.from('ICC_PROFILE\0'),1,1,...icc);
  await seal({crop:jpegURL([255,216,...profile,...jpg.slice(2)])});
  for(const crop of ['data:image/png;base64,AAAA','data:image/jpeg;base64,/9j/2Q==',
    'data:image/jpeg;base64,'+'A'.repeat(75000),jpegURL(thumbnail(143)),jpegURL(thumbnail(144,145)),
    jpegURL(jpg.slice(0,-2)),jpegURL([...jpg,0,1]),jpegURL([255,216,...segment(225,1),...jpg.slice(2)]),
    jpegURL([255,216,255,219,255,255,1,0,255,217]),jpegURL(jpg).replace('base64,','base64, ')]){
    await assert.rejects(seal({crop}),code);
  }
});
test('proposal | member binding is owner-specific and changes on persisted revisions',async()=>{
  assert.match(binding,/^[0-9a-f]{64}$/);
  assert.equal(await memberBinding(master,{...member,aliases:['unused'],former:[],score:.89}),binding);
  assert.notEqual(await memberBinding(hex(32),member),binding);
  const samples=Object.freeze([{...sample,id:'f'.repeat(32)},{...sample,id:'0'.repeat(32),vec:vec(5)}]);
  const pair=await memberBinding(master,{...member,added:samples});
  assert.equal(await memberBinding(master,{...member,added:[...samples].reverse()}),pair);
  assert.equal(samples[0].id,'f'.repeat(32));
  for(const patch of [{id:hex(16)},{name:'TestTwo'},{base:null},{base:{count:2,refs:[vec(1)]}},
    {base:{count:1,refs:[vec(5)]}},{added:[]},{added:[{...sample,id:hex(16)}]},
    {added:[{...sample,date:'2026-12-21'}]},{added:[{...sample,vec:vec(5)}]}]){
    assert.notEqual(await memberBinding(master,{...member,...patch}),binding);
  }
  await assert.rejects(memberBinding(master,{...member,added:[sample,sample]}),code);
});
test('proposal | similarity, image detail, contrast and minimum source dimensions',()=>{
  assert.equal(similarity(vec(1),vec(1)),1);assert.equal(similarity(vec(1),vec(2)),0);
  assert.equal(similarity(vec(1),vec(1).map(x=>-x)),-1);
  assert.throws(()=>similarity([],[]),code);
  const rgba=gray=>{
    const data=new Uint8ClampedArray(144*144*4);
    for(let y=0;y<144;y++)for(let x=0;x<144;x++){
      const n=gray(x,y);data.set([n,n,n,255],4*(x+y*144));
    }
    return data;
  };
  const score=(data,size=144)=>qualityScore(data,144,144,size);
  const sharp=rgba((x,y)=>((x>>3)+(y>>3))%2?195:55);
  assert.ok(Number.isInteger(score(sharp))&&score(sharp)>=25&&score(sharp)<=100);
  assert.ok(score(sharp)>score(sharp,48));
  assert.equal(score(sharp,39.9),0);assert.equal(score(rgba(()=>128)),0);
  assert.ok(score(rgba((x,y)=>126+Math.sin(x/15)*55+Math.sin(y/15)*40))<score(sharp));
  assert.equal(score(rgba((x,y)=>127+(x+y)%2)),0);
  assert.equal(qualityScore(sharp,39,144,144),0);assert.equal(score([]),0);
});
