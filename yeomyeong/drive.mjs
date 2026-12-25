import {readGallery,pack as packed,assertLive} from './vault.mjs?v=ym10';

// Only the relay credential leaves the device. The independent 256-bit data
// key is imported once and thereafter kept as a non-extractable CryptoKey.
const endpoint='https://script.google.com/macros/s/AKfycbye4Jz02SuQeelfKS0Z4MClPVUCghOgt2tqgygUS8ChN3iyhIzBxVTebAYXUo2v1qyJlg/exec';
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const prefix='YMDB1.',limit=5000000;
const remoteContext=encoder.encode('yeomyeong/drive/YMDB1');
const localContext=encoder.encode('yeomyeong/drive/local-link/v1');
const hex64=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const validRev=x=>typeof x==='string'&&/^[-a-zA-Z0-9_]{0,160}$/.test(x);
const id=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
const errors={
  pair:'전용 동기화 연결 파일을 확인해 주세요.',
  storage:'이 브라우저에서 동기화 설정을 열거나 저장하지 못했습니다. 기본 브라우저의 일반 탭을 사용해 주세요.',
  changed:'다른 탭에서 연결이 변경됐습니다. 새로고침 후 다시 시도해 주세요.',
  conflict:'다른 기기의 변경을 먼저 확인해야 합니다.',
  auth:'동기화 연결이 거부됐습니다. 연결 파일을 확인해 주세요.',
  missing:'연결된 드라이브 파일을 찾을 수 없습니다. 원래 파일을 복구해 주세요.',
  private:'파일 공유가 감지되어 중단했습니다. 드라이브 파일을 비공개로 변경해 주세요.',
  size:'암호화한 자료가 동기화 용량을 초과했습니다. 백업 후 불필요한 표본을 줄여 주세요.',
  data:'회원 자료를 열지 못했습니다. 연결 파일과 드라이브의 자료를 확인해 주세요.',
  offline:'동기화 응답을 받지 못했습니다. 인터넷 연결 후 다시 시도해 주세요.',
  error:'드라이브 연결을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'
};
function fail(code){
  if(typeof code!=='string'||!Object.hasOwn(errors,code))code='error';
  throw Object.assign(new Error(errors[code]),{code});
}
function validKey(k){
  return k?.type==='secret'&&k.extractable===false&&k.algorithm?.name==='AES-GCM'&&
    k.algorithm.length===256&&k.usages.includes('encrypt')&&k.usages.includes('decrypt');
}
export async function pair(text){
  const m=typeof text==='string'&&/^YM1\.([0-9a-f]{64})\.([0-9a-f]{64})$/.exec(text.trim());
  if(!m||m[1]===m[2])fail('pair');
  const raw=Uint8Array.from(m[2].match(/../g),b=>parseInt(b,16));
  try{
    const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
    return {auth:m[1],key};
  }catch{fail('storage')}finally{raw.fill(0)}
}
async function seal(key,context,record){
  const clear=encoder.encode(JSON.stringify(record));
  try{
    if(context===remoteContext&&prefix.length+4*Math.ceil((clear.length+28)/3)>limit)fail('size');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:context},key,clear);
    const bytes=new Uint8Array(iv.length+cipher.byteLength);
    bytes.set(iv);bytes.set(new Uint8Array(cipher),iv.length);
    return bytes;
  }finally{clear.fill(0)}
}
async function open(key,context,bytes){
  const clear=new Uint8Array(await crypto.subtle.decrypt({
    name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:context
  },key,bytes.subarray(12)));
  try{return JSON.parse(decoder.decode(clear))}finally{clear.fill(0)}
}
function encode(bytes){
  // Keep non-final chunks divisible by three so padding only occurs at the end.
  const chunks=[prefix],n=3*8192;
  for(let i=0;i<bytes.length;i+=n)chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+n))));
  return chunks.join('');
}
async function decode(key,data){
  if(typeof data!=='string'||!data.startsWith(prefix))fail('data');
  if(data.length>limit)fail('size');
  const body=data.slice(prefix.length);
  if(body.length<40||body.length%4||/[^a-zA-Z0-9+/=]/.test(body))fail('data');
  try{
    const binary=atob(body),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    return await readGallery(await open(key,remoteContext,bytes));
  }catch{fail('data')}
}
async function request(link,requestBody){
  if(!link||!hex64(link.auth)||!validKey(link.key))fail('pair');
  if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(endpoint))fail('error');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),35000);
  let result;
  try{
    const response=await fetch(endpoint,{
      method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},
      credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',redirect:'follow',
      body:JSON.stringify({auth:link.auth,...requestBody}),signal:controller.signal
    });
    if(!response.ok)throw Error();
    result=await response.json();
  }catch{fail('offline')}finally{clearTimeout(timer)}
  if(result?.ok!==true)fail(result?.error);
  if(!validRev(result.rev))fail('error');
  return result;
}
export async function download(link,knownRev=''){
  if(!validRev(knownRev))fail('error');
  const {rev,data,unchanged}=await request(link,{action:'read',known:knownRev});
  if(unchanged===true){
    if(!knownRev||rev!==knownRev)fail('error');
    return {rev,unchanged:true};
  }
  if(!rev){
    if(data!==''||knownRev)fail('missing');
    return {rev,remote:null};
  }
  return {rev,remote:await decode(link.key,data)};
}
export async function upload(link,expectedRev,g){
  if(!validRev(expectedRev))fail('error');
  if(!validKey(link?.key))fail('pair');
  await assertLive(g);
  const data=encode(await seal(link.key,remoteContext,packed(g)));
  const {rev}=await request(link,{action:'write',expected:expectedRev,data});
  if(!rev||rev===expectedRev)fail('error');
  return rev;
}

// Store the link and the last common gallery atomically in a separate database.
// Both keys use IndexedDB structured cloning. The credential is inside the envelope.
const dbName='ym-drive-link-v1',table='links',slot='owner';
let revision;
function database(){
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open(dbName,1);
    let blocked=false;
    r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains(table))r.result.createObjectStore(table)};
    r.onblocked=()=>{blocked=true;reject()};
    r.onerror=()=>reject();
    r.onsuccess=()=>{
      const db=r.result;
      if(blocked){db.close();return}
      db.onversionchange=()=>db.close();
      resolve(db);
    };
  });
}
async function local(action,next,expected,checkpoint){
  let db;
  try{
    db=await database();
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(table,(action==='load'||action==='lookup')?'readonly':'readwrite');
      const store=tx.objectStore(table),read=store.get(action==='lookup'?next:slot);
      let changed=false;
      tx.oncomplete=()=>resolve(read.result);
      tx.onabort=()=>reject(changed?'changed':'storage');
      read.onsuccess=()=>{
        if(action==='load'||action==='lookup')return;
        if(expected!==undefined&&(read.result?.rev??null)!==expected){
          changed=true;tx.abort();return;
        }
        try{
            if(action==='wipe')store.clear();
            else if(action==='clear'){
              if(checkpoint)store.put(checkpoint.value,checkpoint.slot);
              store.delete(slot);
            }else store.put(next,slot);
          }
        catch{tx.abort()}
      };
    });
  }catch(reason){fail(reason==='changed'?'changed':'storage')}finally{db?.close()}
}
export async function loadLink(verify=false){
  const record=await local('load');
  if(verify&&(!record||revision!==record.rev))fail('changed');
  if(!record){revision=null;return null}
  try{
    if(!validKey(record.localKey)||!validKey(record.key)||typeof record.rev!=='string')fail('storage');
    const {auth,base}=await open(record.localKey,localContext,record.cipher);
    if(!hex64(auth))fail('storage');
    const result={auth,key:record.key,base:base===null?null:await readGallery(base)};
    if(!verify)revision=record.rev;
    return result;
  }catch{fail('storage')}
}
export async function saveLink({auth,key,base=null}){
  if(!hex64(auth)||!validKey(key))fail('pair');
  const expected=revision;
  const payload={auth,base:base===null?null:packed(base)};
  let next;
  try{
    const localKey=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const cipher=await seal(localKey,localContext,payload);
    next={rev:id(),localKey,key,cipher};
  }catch{fail('storage')}
  await local('save',next,expected??null);
  revision=next.rev;
}
// A detached checkpoint is sealed with the key from the pairing file.
// Unlink deletes BOTH keys and the credential in the same transaction.
// Only the same pairing can reopen this history after a restart.
async function historySlot(auth){
  const b=await crypto.subtle.digest('SHA-256',encoder.encode('ym-history-v2:'+auth));
  return 'history:'+Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function reconnect(candidate){
  const slot=await historySlot(candidate.auth);
  const record=await local('lookup',slot);
  if(!record)return {...candidate,base:null,reconnecting:false};
  try{
    const data=await open(candidate.key,encoder.encode(slot),record.cipher);
    const base=await readGallery(data.roster);
    if(data.legacy)Object.defineProperty(base,'migrated',{value:true});
    return {...candidate,base,reconnecting:true};
  }catch{fail('storage')}
}
export async function clearLink(link){
  let checkpoint;
  if(link?.base){
    const slot=await historySlot(link.auth);
    const cipher=await seal(link.key,encoder.encode(slot),{roster:packed(link.base),legacy:!!link.base.migrated});
    checkpoint={slot,value:{cipher}};
  }
  await local('clear',null,revision,checkpoint);
  revision=null;
}
export async function wipeHistory(){
  await local('wipe',null,revision);revision=null;
}
export async function assertLinkCurrent(){
  if(((await local('load'))?.rev??null)!==revision)fail('changed');
}
