/* Local-only member gallery. The transfer code is never part of this module. */
const utf = new TextEncoder(), decoder = new TextDecoder('utf-8',{fatal:true});
const SEED='YMRSEED1', BACKUP='YMRBAK01', MODEL='sface-2021dec';
const SECRET_CONTEXT=utf.encode('yeomyeong-local-roster-v1');
const MAX_BYTES=16*1024*1024, MAX_COUNT=1500, MAX_ADDED=40;
const fail = msg=>{throw new Error(msg)};
const check = (ok,msg='회원 자료의 형식이 맞지 않습니다.')=>{if(!ok)fail(msg)};
function webcrypto(){
  const c=globalThis.crypto;
  check(c?.subtle && c?.getRandomValues,'보안 연결에서 이 기능을 사용할 수 있습니다. HTTPS 주소로 열어 주세요.');
  return c;
}
const random=n=>webcrypto().getRandomValues(new Uint8Array(n));
const token=()=>Array.from(random(16),n=>n.toString(16).padStart(2,'0')).join('');
const record=x=>x!==null && typeof x==='object' && !Array.isArray(x);
function canonical(value) {
  check(typeof value==='string','이름을 입력하세요.');
  const name=value.normalize('NFC').trim().replace(/\s+/gu,' ');
  check(name.length>0 && name.length<=48 && /[\p{L}\p{N}]/u.test(name) &&
     !/[,，、|;/\\<>\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069?？]/u.test(name) &&
     !['확인 전','미확인','미등록','보류','미검출','prototype'].includes(name) && !(name in Object.prototype),
     '한 사람의 이름을 정확히 입력하세요.');
  return name;
}
const indexName=n=>n.replace(/\s/gu,'').toLowerCase();
function normalized(v) {
  const length=Math.hypot(...v);
  check(Number.isFinite(length) && length>1e-5,'얼굴을 분석하지 못했습니다. 정면 사진을 다시 선택해 주세요.');
  return v.map(x=>x/length);
}
function checkedVector(v) {
  check(Array.isArray(v) && v.length===128 && v.every(Number.isFinite) && Math.abs(Math.hypot(...v)-1)<0.001,
      '얼굴 표본 형식이 올바르지 않습니다.');
  return [...v];
}
function isoDay(){
  const d=new Date();
  return [String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
function verified(raw) {
  check(record(raw) && raw.version===1 && raw.model===MODEL && Array.isArray(raw.members));
  check(raw.members.length<=MAX_COUNT,'저장할 수 있는 인원을 초과했습니다.');
  const used=new Set(), identifiers=new Set();
  const members=raw.members.map(person=>{
    check(record(person) && Array.isArray(person.added) && person.added.length<=MAX_ADDED);
    const name=canonical(person.name);
    check(!used.has(indexName(name)),'이미 등록한 이름입니다. 동명이인은 구분해서 입력해 주세요.');
    used.add(indexName(name));
    let base=null;
    if(person.base!==null){
      const b=person.base;
      check(record(b) && Array.isArray(b.refs) && [1,2].includes(b.refs.length) &&
       Number.isSafeInteger(b.count) && b.count>0 && b.count<=100000);
      base={count:b.count,refs:b.refs.map(checkedVector)};
    }
    const added=person.added.map(item=>{
      check(record(item) && typeof item.id==='string' && /^[0-9a-f]{32}$/.test(item.id) &&
          !identifiers.has(item.id) && typeof item.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date));
      identifiers.add(item.id);
      return {id:item.id,date:item.date,vec:checkedVector(item.vec)};
    });
    return {name,base,added};
  }).sort((a,b)=>a.name.localeCompare(b.name,'ko'));
  return {version:1,model:MODEL,members};
}
function pack(g){
  return verified({version:1,model:MODEL,members:g?.members});
}
export function gallery(raw) {
  const base=verified(raw),references=Object.create(null),samples=Object.create(null),choices=[];
  for(const p of base.members){
    choices.push(p.name);
    const refs=p.base?.refs.map(v=>[...v])||[];
    if(p.added.length){
      const sum=Array(128).fill(0);
      for(const sample of p.added)for(let i=0;i<128;i++)sum[i]+=sample.vec[i];
      // A single extra view should not displace a reliable prior registration.
      // Retain prior centroids. Add one cohort centroid, with at most two prior votes.
      if(refs.length)for(let i=0;i<128;i++)sum[i]+=Math.min(2,p.base.count)*refs[refs.length-1][i];
      refs.push(normalized(sum));
    }
    if(refs.length){
      references[p.name]=refs;
      samples[p.name]=(p.base?.count||0)+p.added.length;
    }
  }
  return {...base,choices,references,samples,threshold:0.45,margin:0.07,dates:[]};
}
export const createGallery=()=>gallery({version:1,model:MODEL,members:[]});
function find(raw,n){
  const key=indexName(canonical(n));
  const p=raw.members.find(item=>indexName(item.name)===key);
  check(p,'이름을 회원 명단에서 찾지 못했습니다.');
  return p;
}
export function addMember(g,name) {
  const raw=pack(g);raw.members.push({name:canonical(name),base:null,added:[]});return gallery(raw);
}
export function renameMember(g,oldName,newName) {
  const raw=pack(g);find(raw,oldName).name=canonical(newName);return gallery(raw);
}
export function removeMember(g,name) {
  const raw=pack(g),p=find(raw,name);raw.members.splice(raw.members.indexOf(p),1);return gallery(raw);
}
export function samplesFor(g,name) {
  const p=find(g,name);
  return [...(p.base?[{id:'base',date:'',count:p.base.count,base:true}]:[]),
    ...p.added.map(({id,date})=>({id,date,count:1,base:false}))];
}
// Only call after explicit consent and visual confirmation in the enrolment UI.
export function addSample(g,name,vec) {
  const raw=pack(g),n=canonical(name);
  let p=raw.members.find(a=>indexName(a.name)===indexName(n));
  if(!p){p={name:n,base:null,added:[]};raw.members.push(p)}
  check(p.added.length<MAX_ADDED,'휴대폰 표본은 한 명당 40개까지 저장할 수 있습니다. 이전 표본을 삭제한 후 추가하세요.');
  check((Array.isArray(vec)||ArrayBuffer.isView(vec)) && vec.length===128 && Array.from(vec).every(Number.isFinite),
    '사진에서 검출된 얼굴을 다시 선택하세요.');
  const v=normalized(Array.from(vec));
  for(const m of raw.members){
    for(const previous of [...m.added.map(a=>a.vec),...(m.base?.refs||[])]){
      let same=true;
      for(let i=0;i<128;i++) if(Math.abs(v[i]-previous[i])>1e-6){same=false;break}
      check(!same,'이미 등록된 사진입니다. 등록한 이름을 확인하거나 다른 사진을 사용하세요.');
    }
  }
  p.added.push({id:token(),date:isoDay(),vec:v});return gallery(raw);
}
export function removeSample(g,name,id){
  const raw=pack(g),p=find(raw,name);
  if(id==='base' && p.base)p.base=null;
  else{
    const i=p.added.findIndex(s=>s.id===id);
    check(i>=0,'삭제할 표본을 찾지 못했습니다.');p.added.splice(i,1);
  }
  return gallery(raw);
}
export function clearFace(g,name){
  const raw=pack(g),p=find(raw,name);p.added=[];p.base=null;return gallery(raw);
}

function asBytes(data){
  if(data instanceof ArrayBuffer)return new Uint8Array(data);
  if(ArrayBuffer.isView(data))return new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
  fail('회원 자료 파일을 선택하세요.');
}
function joined(...pieces){
  const out=new Uint8Array(pieces.reduce((n,b)=>n+b.byteLength,0));let i=0;
  for(const b of pieces){out.set(asBytes(b),i);i+=b.byteLength}
  return out;
}
async function passwordKey(str,salt) {
  const s=webcrypto().subtle;
  const k=await s.importKey('raw',utf.encode(str),'PBKDF2',false,['deriveKey']);
  return s.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},k,
             {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
function password(pass){
  check(typeof pass==='string' && pass.trim().length>=8 && pass.length<=512,
    '백업 비밀번호는 8자 이상 512자 이하로 입력하세요.');
  return pass.normalize('NFC');
}
async function decryptFile(bytes,magic,secret){
  const b=asBytes(bytes);
  check(b.byteLength>52 && b.byteLength<=MAX_BYTES && decoder.decode(b.subarray(0,8))===magic,
    magic===SEED?'초기 등록 자료를 불러오지 못했습니다.':'여명 회원 백업 파일인지 확인하세요.');
  const key=await passwordKey(secret,b.subarray(8,24));
  let clear;
  try {
    clear=await webcrypto().subtle.decrypt({name:'AES-GCM',iv:b.subarray(24,36),additionalData:b.subarray(0,36)},key,b.subarray(36));
  } catch{
    fail(magic===SEED?'등록 코드가 일치하지 않습니다.':'비밀번호가 일치하지 않거나 파일이 손상됐습니다.');
  }
  try{return gallery(JSON.parse(decoder.decode(clear)))}
  finally{new Uint8Array(clear).fill(0)}
}
export async function unlockSeed(bytes,code){
  const s=String(code??'').normalize('NFKC').replace(/[\s‐‑‒–—−-]/gu,'').toUpperCase().replace(/O/g,'0').replace(/[IL]/g,'1');
  check(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{28}$/.test(s),'28자리 초기 등록 코드를 입력하세요.');
  return decryptFile(bytes,SEED,s);
}
export async function exportBackup(g,pass) {
  const salt=random(16),iv=random(12),header=joined(utf.encode(BACKUP),salt,iv);
  const key=await passwordKey(password(pass),salt);
  const bytes=utf.encode(JSON.stringify(pack(g)));
  check(bytes.byteLength+52<=MAX_BYTES,'백업할 자료가 너무 큽니다.');
  try{return joined(header,await webcrypto().subtle.encrypt({name:'AES-GCM',iv,additionalData:header},key,bytes))}
  finally{bytes.fill(0)}
}
export async function importBackup(bytes,pass){return decryptFile(bytes,BACKUP,password(pass))}

// A single atomic object contains a structured-cloned, non-extractable key and authenticated data.
// Like every browser-local vault, this protects persisted data, not a compromised browser or script.
const DB='ym-attendance-local-v1', TABLE='members', SINGLETON='current';
const DISK='이 브라우저에서 회원 자료를 저장할 수 없습니다. 기본 브라우저의 일반 탭에서 다시 열어 주세요.';
let revision; // A second tab must reload after this tab changes or deletes the record.
async function database(){
  check(globalThis.indexedDB,DISK);
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open(DB,1);
    r.onerror=()=>reject(new Error(DISK));
    let blocked=false;
    r.onblocked=()=>{blocked=true;reject(new Error('다른 탭을 닫고 다시 열어 주세요.'))};
    r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains(TABLE))r.result.createObjectStore(TABLE)};
    r.onsuccess=()=>{
      const db=r.result;
      if(blocked){db.close();return}
      db.onversionchange=()=>db.close();resolve(db);
    };
  });
}
async function access(operation,next,expected) {
  let db;
  try{db=await database()}catch{fail(DISK)}
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(TABLE,operation==='load'?'readonly':'readwrite');
      const store=tx.objectStore(TABLE);
      let now,reason;
      tx.oncomplete=()=>resolve(now);
      tx.onabort=()=>reject(new Error(reason||DISK));
      if(operation==='wipe'){store.clear();return}
      const read=store.get(SINGLETON);
      read.onsuccess=()=>{
        now=read.result;
        if(operation==='save'){
          if(expected!==undefined && (now?.rev??null)!==expected){
            reason='다른 탭에서 회원 자료가 변경됐습니다. 새로고침 후 다시 시도하세요.';
            tx.abort();return;
          }
          try{store.put(next,SINGLETON)}catch{reason=DISK;tx.abort()}
        }
      };
    });
  }finally{db.close()}
}
export async function loadVault(){
  const record=await access('load');
  if(!record){revision=null;return null}
  const s=webcrypto().subtle;
  let clear;
  try{
    check(record.key.extractable===false && typeof record.rev==='string');
    clear=await s.decrypt({name:'AES-GCM',iv:record.iv,additionalData:SECRET_CONTEXT},record.key,record.cipher);
    const g=gallery(JSON.parse(decoder.decode(clear)));
    revision=record.rev;
    return g;
  }catch{
    fail('이 브라우저의 회원 자료를 열지 못했습니다. 비밀번호로 보호된 백업을 확인하세요.');
  }finally{if(clear)new Uint8Array(clear).fill(0)}
}
export async function saveVault(g) {
  const expected=revision,s=webcrypto().subtle;
  const payload=pack(g),bytes=utf.encode(JSON.stringify(payload));
  check(bytes.byteLength+52<=MAX_BYTES,'자료가 너무 큽니다. 불필요한 표본을 삭제하세요.');
  let record;
  try{
    const iv=random(12);
    const key=await s.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const cipher=await s.encrypt({name:'AES-GCM',iv,additionalData:SECRET_CONTEXT},key,bytes);
    record={rev:token(),iv,key,cipher};
  }finally{bytes.fill(0)}
  await access('save',record,expected);
  revision=record.rev;
  return gallery(payload);
}
export async function wipeVault(){
  await access('wipe');revision=null;
}
export async function assertVaultCurrent(){
  check(((await access('load'))?.rev??null)===revision,'다른 탭에서 회원 자료가 변경됐습니다. 새로고침 후 다시 시도하세요.');
}
