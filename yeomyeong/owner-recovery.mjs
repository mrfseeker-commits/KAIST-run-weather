// Latest pre-sync snapshot plus a separate, verified migration snapshot.
import {gallery} from './vault.mjs?v=ym10';

const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const aad=encoder.encode('yeomyeong/pre-sync/v1');
const table='snapshots';
const failure=()=>Object.assign(new Error('이 기기의 동기화 직전 백업을 열거나 저장할 수 없습니다. 저장 공간과 브라우저 설정을 확인하세요.'),{code:'recovery'});

function database(){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('ym-sync-recovery-v1',1);
    let blocked=false;
    request.onblocked=()=>{blocked=true;reject(failure())};
    request.onerror=()=>reject(failure());
    request.onupgradeneeded=()=>request.result.createObjectStore(table);
    request.onsuccess=()=>{
      const db=request.result;
      if(blocked){db.close();return}
      db.onversionchange=()=>db.close();
      resolve(db);
    };
  });
}

// Crypto runs outside the transaction. Reject a stale replacement if a second
// tab has saved or cleared the snapshot since we read it.
async function access(action,next,expected,slot){
  let db;
  try{
    db=await database();
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(table,action==='read'?'readonly':'readwrite');
      const store=tx.objectStore(table),read=store.get(slot);
      tx.onabort=()=>reject(failure());
      tx.oncomplete=()=>resolve(read.result);
      read.onsuccess=()=>{
        if(action==='read')return;
        try{
          if(action==='clear'){store.delete('previous');store.delete('migration');store.delete('approval')}
          else if(read.result?.rev!==expected)tx.abort();
          else store.put(next,slot);
        }catch{tx.abort()}
      };
    });
  }catch{throw failure()}finally{db?.close()}
}

function packed(g){
  const {version,model,members,history}=gallery(g);
  return {version,model,members,history};
}

async function readRecord({key,iv,cipher,rev}){
  let bytes;
  try{
    if(key.extractable!==false||typeof rev!=='string')throw failure();
    bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad},key,cipher));
    const {at,roster}=JSON.parse(decoder.decode(bytes));
    if(!Number.isSafeInteger(at)||at<0)throw failure();
    return {at,gallery:gallery(roster)};
  }catch{throw failure()}finally{bytes?.fill(0)}
}

export async function saveRecovery(g,slot='previous'){
  if(!['previous','migration','approval'].includes(slot))throw failure();
  const roster=packed(g),previous=await access('read',null,null,slot);
  if(previous){
    const saved=await readRecord(previous);
    if(JSON.stringify(packed(saved.gallery))===JSON.stringify(roster))return;
    if(slot==='migration')throw Error('기존 전환 백업과 현재 자료가 달라 중단했습니다. 백업은 보존됩니다.');
  }
  const bytes=encoder.encode(JSON.stringify({at:Date.now(),roster}));
  try{
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,bytes);
    const rev=Array.from(iv).join('.');
    await access('save',{rev,key,iv,cipher},previous?.rev,slot);
  }catch{throw failure()}finally{bytes.fill(0)}
}

export async function loadRecovery(slot='previous'){
  const record=await access('read',null,null,slot);
  return record?readRecord(record):null;
}

export async function clearRecovery(){
  await access('clear',null,null,'previous');
}
