// Keep a wrapped credential and the maximum accepted revision in IndexedDB.
// There is deliberately no store for the decrypted roster or its ciphertext.
import {error,ensure} from './team-transport.mjs';
export function deviceStore(role){
  ensure(['owner','staff'].includes(role));
  const context=new TextEncoder().encode('ym-device-v1/'+role);
  let rev=null;
  function transact(next){
    return new Promise((resolve,reject)=>{
      const db=indexedDB.open('ym-team-'+role+'-v1',1);
      let blocked=false;
      const fail=()=>reject(error('storage'));
      db.onblocked=()=>{blocked=true;fail()};db.onerror=fail;
      db.onupgradeneeded=()=>db.result.createObjectStore('session');
      db.onsuccess=()=>{
        const handle=db.result;
        if(blocked){handle.close();return}
        handle.onversionchange=()=>handle.close();
        try{
          const tx=handle.transaction('session',next===undefined?'readonly':'readwrite');
          const store=tx.objectStore('session'),get=store.get('auth');
          get.onsuccess=()=>{
            if(next===undefined)return;
            if((get.result?.rev??null)!==rev){tx.abort();return}
            if(next)store.put(next,'auth');else store.delete('auth');
          };
          tx.oncomplete=()=>{handle.close();resolve(get.result)};
          tx.onabort=()=>{handle.close();fail()};
        }catch{handle.close();fail()}
      };
    });
  }
  return {
    async load(){
      const item=await transact();rev=item?.rev??null;
      if(!item)return null;
      try{
        const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:item.iv,additionalData:context},item.key,item.box));
        try{return JSON.parse(new TextDecoder().decode(bytes))}finally{bytes.fill(0)}
      }catch{throw error('storage')}
    },
    async save(data){
      const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const clear=new TextEncoder().encode(JSON.stringify(data));
      try{
        const box=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:context},key,clear);
        const next={key,box,iv,rev:crypto.randomUUID()};
        await transact(next);rev=next.rev;
      }finally{clear.fill(0)}
    },
    async clear(){await transact(null);rev=null}
  };
}
