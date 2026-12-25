// Only public, hash-pinned inference files enter this database. Enrollment and
// the transfer code must never be stored here. The encrypted seed stays in the
// setup file. Reading a setup file does not replace local data.
import {unlockSeed} from './vault.mjs?v=ym10';

const packFiles = Object.freeze([
  ['wasm',11210254,'71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4'],
  ['det',229746,'566a603a395711c0f0c2449040334ae6e41eb774ad24c72bc1d1688d69501fa7'],
  ['rec',38688787,'ae6a6ac44d2bdc87924e75fb23d8212430dd24f037f5e035c21deff99afc8b61']
]);
const packHeaderLength=24, packAssetSize=packFiles.reduce((n,[,size])=>n+size,0);
const packFormatError='여명 초기 설정 파일(Yeomyeong_Setup.bin)을 다시 선택해 주세요.';
const packAssetError='인식 파일이 손상되었거나 버전이 다릅니다. 초기 설정 파일을 다시 불러와 주세요.';
const packDiskError='인식 파일을 저장하거나 읽지 못했습니다. 브라우저의 저장 공간과 사이트 데이터 설정을 확인해 주세요.';

function packCheck(ok,message=packFormatError) {
  if (!ok) throw new Error(message);
}
async function verifyPackPart(name,bytes) {
  const [,size,hash]=packFiles.find(([key])=>key===name);
  packCheck(bytes instanceof Uint8Array && bytes.byteLength===size &&
    bytes.buffer instanceof ArrayBuffer && bytes.buffer.byteLength===size,packAssetError);
  packCheck(globalThis.crypto?.subtle,'안전한 브라우저 환경에서 열어 주세요.');
  const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
  const hex=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  packCheck(hex===hash,packAssetError);
  return bytes;
}
async function verifyPackAssets(assets) {
  const clean={};
  for (const [name] of packFiles) clean[name]=await verifyPackPart(name,assets?.[name]);
  return clean;
}

export async function importPack(file,code) {
  const source=file instanceof ArrayBuffer ? new Uint8Array(file) : file;
  const blob=typeof Blob!=='undefined' && source instanceof Blob;
  packCheck(blob || source instanceof Uint8Array);
  const size=blob ? source.size : source.byteLength;
  const seedSize=size-packHeaderLength-packAssetSize;
  packCheck(seedSize>64 && seedSize<=2**21);
  // Read slices to avoid buffering the entire file twice on phones. Copy a
  // typed input to standalone buffers so no view retains the encrypted seed.
  let offset=0;
  async function take(count) {
    const start=offset;
    offset+=count;
    const bytes=blob ? new Uint8Array(await source.slice(start,offset).arrayBuffer())
                     : new Uint8Array(source.subarray(start,offset));
    packCheck(bytes.byteLength===count);
    return bytes;
  }
  const head=await take(packHeaderLength);
  const view=new DataView(head.buffer);
  packCheck(new TextDecoder().decode(head.subarray(0,8))==='YMRPACK1');
  packCheck(view.getUint32(8,true)===seedSize);
  packFiles.forEach(([,n],index)=>packCheck(view.getUint32(12+index*4,true)===n));
  const gallery=await unlockSeed(await take(seedSize),code);
  const assets={};
  for (const [name,n] of packFiles) assets[name]=await verifyPackPart(name,await take(n));
  packCheck(offset===size);
  return {gallery,assets};
}

const packDb='ym-vision-assets-v1', packStore='public', packKey='current';
function openPackDatabase() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(packDb,1);
    let blocked=false;
    req.onupgradeneeded=()=>req.result.createObjectStore(packStore);
    req.onsuccess=()=>{
      const db=req.result;
      if (blocked) {db.close();return}
      db.onversionchange=()=>db.close();
      resolve(db);
    };
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>{blocked=true;reject(new Error(packDiskError))};
  });
}
async function packTransaction(mode,action) {
  let db;
  try {
    db=await openPackDatabase();
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction(packStore,mode);
      tx.onabort=()=>reject(tx.error);
      tx.onerror=()=>reject(tx.error);
      const request=action(tx.objectStore(packStore));
      tx.oncomplete=()=>resolve(request.result);
    });
  } catch {
    throw new Error(packDiskError);
  } finally {
    db?.close();
  }
}
export async function saveAssets(assets) {
  const verified=await verifyPackAssets(assets);
  await packTransaction('readwrite',store=>store.put(verified,packKey));
}
export async function loadAssets() {
  const stored=await packTransaction('readonly',store=>store.get(packKey));
  return stored==null ? null : verifyPackAssets(stored);
}
export async function hasAssets() {
  // Presence only. Calling loadAssets always verifies the bytes before use.
  return (await packTransaction('readonly',store=>store.count(packKey)))===1;
}
export async function eraseAssets() {
  await packTransaction('readwrite',store=>store.clear());
}
