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
// v2: tombstones contain only identifiers and equality digests. Never retain
// raw vectors or a plaintext deleted name in the deletion log.
const fields=['members','names','samples','photos','guards'];
const idOK=x=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x);
function ids(list){
  check(Array.isArray(list)&&list.every(idOK));
  return [...new Set(list)].sort();
}
export function combineHistory(...histories){
  const out={};
  for(const f of fields){
    const items=histories.flatMap(h=>h[f]);
    if(f==='guards'){
      check(items.every(v=>typeof v==='string'&&/^[0-9a-f]{34}$/.test(v)&&parseInt(v.slice(0,2),16)<129));
      out[f]=[...new Set(items)].sort();
    }else out[f]=ids(items);
  }
  return out;
}
function validateHistory(h){
  check(record(h)&&fields.every(f=>Array.isArray(h[f])));
  return combineHistory(h);
}
async function identity(tag,value){
  const data=utf.encode(tag+'\0'+value);
  try{
    const digest=await webcrypto().subtle.digest('SHA-256',data);
    return Array.from(new Uint8Array(digest,0,16),x=>x.toString(16).padStart(2,'0')).join('');
  }finally{data.fill(0)}
}
const nameKey=n=>identity('name',indexName(canonical(n)));
const photoKey=v=>identity('photo',JSON.stringify(v));
// The enrolment UI also considers two different IDs duplicates when all
// 128 components differ by at most 1e-6. Keep a secondary digest for this
// boundary case. One coordinate can be close to at most one of 129 shifted
// grid boundaries, so at least one shift is safe across all 128 dimensions.
// A coarse hit is ambiguous. Stop for review, never erase on this hit alone.
const step=2.1e-6,width=129*step;
const bucket=(n,shift)=>(n+shift*step)/width;
async function guardKey(v,shift){
  const cells=v.map(n=>Math.floor(bucket(n,shift)));
  return shift.toString(16).padStart(2,'0')+await identity('review',cells.join(','));
}
async function guardFor(v){
  for(let shift=0;shift<129;shift++){
    if(v.every(n=>{
      const f=bucket(n,shift);
      return Math.abs(f-Math.round(f))*width>1.01e-6;
    }))return guardKey(v,shift);
  }
  fail('표본의 삭제 이력을 만들 수 없습니다.');
}
async function checkFormerNames(g){
  const owners=new Map();
  for(const p of g.members){
    for(const key of p.former){
      check(!owners.has(key)||owners.get(key)===p.id,'두 회원의 이전 이름이 겹칩니다. 이름을 확인하세요.');
      owners.set(key,p.id);
    }
  }
  if(owners.size)for(const p of g.members){
    const owner=owners.get(await nameKey(p.name));
    check(!owner||owner===p.id,'다른 회원의 이전 이름입니다. 구별되는 이름을 사용하세요.');
  }
}
// Migrate every v1 boundary (seed, backup, vault, link checkpoint and Drive).
// Two copies of a name-only v1 record must start with the same ID.
export async function readGallery(raw){
  if(raw?.version!==1)return gallery(raw);
  check(raw.model===MODEL&&Array.isArray(raw.members)&&raw.members.length<=MAX_COUNT);
  const members=await Promise.all(raw.members.map(async p=>({
    ...p,id:await identity('legacy',indexName(canonical(p.name))),aliases:[],former:[]
  })));
  const g=gallery({version:2,model:MODEL,members,history:combineHistory()});
  Object.defineProperty(g,'migrated',{value:true});
  return g;
}
function fresh(name){return {id:token(),aliases:[],former:[],name,base:null,added:[]}}
async function markFaces(h,base,added){
  for(const item of added)h.samples.push(item.id);
  for(const v of [...(base?.refs||[]),...added.map(x=>x.vec)]){
    h.photos.push(await photoKey(v));h.guards.push(await guardFor(v));
  }
}
async function markMember(h,p){
  h.members.push(p.id,...p.aliases);
  h.names.push(await nameKey(p.name),...p.former);
  await markFaces(h,p.base,p.added);
}
// A v1 sample may be deduplicated under a different ID or folded into
// the seed bundle. Compare the same way as enrolment before inferring a loss.
export function containsPhoto(person,vec){
  const matches=v=>v.length===vec.length&&v.every((x,i)=>Math.abs(x-vec[i])<=1e-6);
  return !!person.base?.refs.some(matches)||person.added.some(s=>matches(s.vec));
}
// During a v1 upgrade the last shared checkpoint is evidence for deletions
// that predate v2. Only infer these differences for a migrated checkpoint.
export async function inferRemoved(before,after){
  const h=combineHistory();
  if(!before?.migrated)return h;
  for(const p of before.members){
    const q=after.members.find(x=>x.id===p.id||x.aliases.includes(p.id));
    if(!q){
      const moved=after.members.some(x=>x.added.some(s=>p.added.some(t=>t.id===s.id))||
        x.base?.refs.some(v=>p.base?.refs.some(w=>JSON.stringify(v)===JSON.stringify(w))));
      check(!moved,'이전 버전에서 바뀐 이름을 먼저 확인하세요. 자동 병합을 중단했습니다.');
      await markMember(h,p);
    }else{
      const lost=p.added.filter(x=>!q.added.some(y=>x.id===y.id)&&!containsPhoto(q,x.vec));
      const bundle=q.base?null:p.base;
      const absent=[...(bundle?.refs||[]),...lost.map(x=>x.vec)];
      check(!absent.some(v=>after.members.some(person=>containsPhoto(person,v))),
        '이전 표본의 등록 위치가 변경됐습니다. 두 기기의 자료를 확인하세요.');
      await markFaces(h,bundle,lost);
    }
  }
  return h;
}
// Apply the combined tombstones to a stale copy. Used on merge, receive,
// and explicit backup import. Absence alone on first pairing is not deletion.
export async function withoutDeleted(input,...histories){
  const raw=pack(input),h=combineHistory(raw.history,...histories);
  const gone=new Set(h.members),names=new Set(h.names),photos=new Set(h.photos),samples=new Set(h.samples);
  const guards=new Set(h.guards),shifts=new Set(h.guards.map(key=>parseInt(key.slice(0,2),16)));
  async function deleted(v){
    if(photos.has(await photoKey(v)))return true;
    for(const shift of shifts)if(guards.has(await guardKey(v,shift)))
      fail('삭제한 표본과 거의 일치하는 자료입니다. 해당 표본을 확인한 뒤 다시 시도하세요.');
    return false;
  }
  const members=[];
  for(const p of raw.members){
    if(gone.has(p.id)||p.aliases.some(id=>gone.has(id))||
       (names.size&&(names.has(await nameKey(p.name))||p.former.some(n=>names.has(n)))))continue;
    if(photos.size&&p.base){
      for(const v of p.base.refs)if(await deleted(v)){p.base=null;break}
    }
    if(samples.size||photos.size){
      const live=[];
      for(const x of p.added)if(!samples.has(x.id)&&(!photos.size||!await deleted(x.vec)))live.push(x);
      p.added=live;
    }
    members.push(p);
  }
  return gallery({...raw,history:h,members});
}
// Reject direct re-registration with a retired name or identical photo.
// The operator may register a genuinely new person under a distinct name.
export async function assertLive(g){
  await checkFormerNames(g);
  const live=await withoutDeleted(g);
  check(live.members.length===g.members.length,'삭제한 회원의 이름입니다. 새 회원은 구별되는 이름을 사용하세요.');
  check(live.members.every((p,i)=>p.added.length===g.members[i].added.length&&!!p.base===!!g.members[i].base),
    '이전에 삭제한 얼굴 표본입니다. 다른 사진을 사용하세요.');
}
function verified(raw) {
  check(record(raw) && raw.version===2 && raw.model===MODEL && Array.isArray(raw.members));
  check(raw.members.length<=MAX_COUNT,'저장할 수 있는 인원을 초과했습니다.');
  const history=validateHistory(raw.history),used=new Set(), identifiers=new Set(),people=new Set();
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
    const id=person.id,aliases=ids(person.aliases),former=ids(person.former);
    for(const key of [id,...aliases]){
      check(idOK(key)&&!people.has(key),'회원 식별자가 중복되었거나 잘못되었습니다.');
      people.add(key);
    }
    return {id,aliases,former,name,base,added};
  }).sort((a,b)=>a.name.localeCompare(b.name,'ko'));
  return {version:2,model:MODEL,members,history};
}
export function pack(g){
  return verified(g);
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
export const createGallery=()=>gallery({version:2,model:MODEL,members:[],history:combineHistory()});
function find(raw,n){
  const key=indexName(canonical(n));
  const p=raw.members.find(item=>indexName(item.name)===key);
  check(p,'이름을 회원 명단에서 찾지 못했습니다.');
  return p;
}
export function addMember(g,name) {
  const raw=pack(g);raw.members.push(fresh(canonical(name)));return gallery(raw);
}
export async function renameMember(g,oldName,newName) {
  const raw=pack(g),p=find(raw,oldName);
  p.former.push(await nameKey(p.name));p.name=canonical(newName);return gallery(raw);
}
export async function removeMember(g,name) {
  const raw=pack(g),p=find(raw,name);await markMember(raw.history,p);raw.members.splice(raw.members.indexOf(p),1);return gallery(raw);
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
  if(!p){p=fresh(n);raw.members.push(p)}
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
export async function removeSample(g,name,id){
  const raw=pack(g),p=find(raw,name);
  if(id==='base' && p.base){await markFaces(raw.history,p.base,[]);p.base=null}
  else{
    const i=p.added.findIndex(s=>s.id===id);
    check(i>=0,'삭제할 표본을 찾지 못했습니다.');await markFaces(raw.history,null,[p.added[i]]);p.added.splice(i,1);
  }
  return gallery(raw);
}
export async function clearFace(g,name){
  const raw=pack(g),p=find(raw,name);await markFaces(raw.history,p.base,p.added);p.added=[];p.base=null;return gallery(raw);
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
  try{return await readGallery(JSON.parse(decoder.decode(clear)))}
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
export async function loadVault(verify=false){
  const record=await access('load');
  if(verify&&(!record||revision!==record.rev))fail('기기의 저장 버전이 변경되어 확인을 중단했습니다.');
  if(!record){revision=null;return null}
  const s=webcrypto().subtle;
  let clear;
  try{
    check(record.key.extractable===false && typeof record.rev==='string');
    clear=await s.decrypt({name:'AES-GCM',iv:record.iv,additionalData:SECRET_CONTEXT},record.key,record.cipher);
    const g=await readGallery(JSON.parse(decoder.decode(clear)));
    if(!verify)revision=record.rev;
    return g;
  }catch{
    fail('이 브라우저의 회원 자료를 열지 못했습니다. 비밀번호로 보호된 백업을 확인하세요.');
  }finally{if(clear)new Uint8Array(clear).fill(0)}
}
export async function saveVault(g) {
  const expected=revision,s=webcrypto().subtle;
  const payload=pack(g),bytes=utf.encode(JSON.stringify(payload));
  await assertLive(payload);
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
