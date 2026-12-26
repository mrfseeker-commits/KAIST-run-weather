// Pure, browser/Node WebCrypto wire format. No persistence or network access.
// The only roster inputs accepted from an owner's gallery are choices and
// derived recognition references. Owner state and per-enrolment data stay out.
const MODEL='sface-2021dec', MAX_ROWS=1500, MAX_BOX=3_000_000;
const IV_BYTES=12, TAG_BYTES=16;
const utf=new TextEncoder(), decode=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const invalid=()=>Object.assign(new Error('공유 명단의 형식이나 연결 정보를 확인하세요.'),{code:'team_data'});
const check=ok=>{if(!ok)throw invalid()};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const shape=(x,a,b)=>object(x)&&Object.keys(x).length===2&&Object.hasOwn(x,a)&&Object.hasOwn(x,b);
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const validHex=(s,n)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s);
function bytes(s,n){
  check(validHex(s,n));
  return Uint8Array.from(s.match(/../g),p=>parseInt(p,16));
}
export function randomHex(size=32){
  check(Number.isSafeInteger(size)&&size>=1&&size<=65536);
  return hex(crypto.getRandomValues(new Uint8Array(size)));
}
async function importSecret(value,algorithm,usage){
  const raw=bytes(value,64);
  try{return await crypto.subtle.importKey('raw',raw,algorithm,false,[usage])}
  finally{raw.fill(0)}
}
export async function deriveKey(master,id){
  try{
    const salt=bytes(id,32),info=utf.encode('yeomyeong/team/reader/v1');
    const key=await importSecret(master,'HKDF','deriveBits');
    const derived=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},key,256);
    try{return hex(derived)}finally{new Uint8Array(derived).fill(0)}
  }catch{throw invalid()}
}

function nameOf(raw){
  check(typeof raw==='string'&&raw.length<=192&&
    !/[,，、|;/\\<>\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\ud800-\udfff?？]/u.test(raw));
  const name=raw.normalize('NFC').trim().replace(/\s+/gu,' ');
  check(name.length<=48&&/[\p{L}\p{N}]/u.test(name)&&!(name in Object.prototype)&&
    !['확인 전','미확인','미등록','보류','미검출','prototype'].includes(name));
  return name;
}
function vector(input){
  check(Array.isArray(input)&&input.length===128);
  const v=[];
  for(let i=0;i<128;i++){
    const n=input[i];
    check(Object.hasOwn(input,i)&&Number.isFinite(n));
    v.push(n===0?0:n);
  }
  check(Math.abs(Math.hypot(...v)-1)<0.001);
  return v;
}
// Rebuild every field in deterministic order. Raw IDs, dates, history, counts
// and user-defined serialization methods are never forwarded to JSON.stringify.
function canonical(input){
  check(shape(input,'model','rows')&&input.model===MODEL&&Array.isArray(input.rows)&&input.rows.length<=MAX_ROWS);
  const used=new Set(),rows=[];
  for(const item of input.rows){
    const bound=object(item)&&Object.hasOwn(item,'binding');
    check((bound?Object.keys(item).length===3&&Object.hasOwn(item,'name')&&Object.hasOwn(item,'refs')&&validHex(item.binding,64):shape(item,'name','refs'))&&Array.isArray(item.refs)&&item.refs.length<=3);
    const name=nameOf(item.name),key=name.replace(/\s/gu,'').toLowerCase();
    check(!used.has(key));used.add(key);
    const refs=[];
    for(const v of item.refs)refs.push(vector(v));
    rows.push(bound?{name,refs,binding:item.binding}:{name,refs});
  }
  // Code-unit order, independent of the locale/ICU version on each device.
  rows.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  return {model:MODEL,rows};
}
export function project(g){
  check(object(g)&&Array.isArray(g.choices)&&g.choices.length<=MAX_ROWS&&object(g.references));
  const rows=[];
  for(const name of g.choices){
    check(typeof name==='string');
    rows.push({name,refs:Object.hasOwn(g.references,name)?g.references[name]:[]});
  }
  return canonical({model:MODEL,rows});
}
export function asGallery(input){
  const choices=[],bindings=Object.create(null),references=Object.create(null),samples=Object.create(null);
  for(const {name,refs,binding} of canonical(input).rows){
    if(binding)bindings[name]=binding;
    choices.push(name);
    if(refs.length){
      references[name]=Object.freeze(refs.map(v=>Object.freeze(v)));
      samples[name]=refs.length; // Count references only. No original sample counts.
    }
  }
  return Object.freeze({bindings:Object.freeze(bindings),choices:Object.freeze(choices),references:Object.freeze(references),
    threshold:0.45,margin:0.07,samples:Object.freeze(samples),dates:Object.freeze([])});
}
function payload(projection){
  const plain=utf.encode(JSON.stringify(canonical(projection)));
  if(4*Math.ceil((plain.length+IV_BYTES+TAG_BYTES)/3)>MAX_BOX){plain.fill(0);throw Object.assign(Error('공유용 명단이 기기당 3 MB를 넘습니다. 운영진 명단을 갱신하지 않았습니다.'),{code:'limit'})}
  return plain;
}
export async function tagFor(master,projection){
  let plain;
  try{
    plain=payload(projection);
    const key=await importSecret(master,{name:'HMAC',hash:'SHA-256'},'sign');
    return hex(await crypto.subtle.sign('HMAC',key,plain));
  }catch(e){if(e?.code==='limit')throw e;throw invalid()}finally{plain?.fill(0)}
}
function header(id,seq,tag){
  check(validHex(id,32)&&Number.isSafeInteger(seq)&&seq>=1&&validHex(tag,64));
  return utf.encode(JSON.stringify(['yeomyeong/team/box/v1',id,seq,tag]));
}
function encode64(data){
  const chunks=[],width=3*8192;
  for(let i=0;i<data.length;i+=width)chunks.push(btoa(String.fromCharCode(...data.subarray(i,i+width))));
  return chunks.join('');
}
function decode64(box){
  check(typeof box==='string'&&box.length<=MAX_BOX&&box.length>=40&&box.length%4===0&&
    !/[^A-Za-z0-9+/=]/.test(box));
  const binary=atob(box);
  check(binary.length>IV_BYTES+TAG_BYTES&&btoa(binary)===box);
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
export async function sealBox(key,id,seq,tag,projection){
  let plain;
  try{
    const additionalData=header(id,seq,tag),iv=crypto.getRandomValues(new Uint8Array(IV_BYTES));
    plain=payload(projection);
    const aes=await importSecret(key,'AES-GCM','encrypt');
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData,tagLength:128},aes,plain);
    const out=new Uint8Array(iv.length+cipher.byteLength);
    out.set(iv);out.set(new Uint8Array(cipher),iv.length);
    return encode64(out);
  }catch(e){if(e?.code==='limit')throw e;throw invalid()}finally{plain?.fill(0)}
}
export async function openBox(key,id,seq,tag,box){
  let plain;
  try{
    const additionalData=header(id,seq,tag),data=decode64(box),iv=data.subarray(0,IV_BYTES);
    const aes=await importSecret(key,'AES-GCM','decrypt');
    plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData,tagLength:128},aes,data.subarray(IV_BYTES)));
    const text=decode.decode(plain),projection=canonical(JSON.parse(text));
    check(JSON.stringify(projection)===text);
    return projection;
  }catch(e){if(e?.code==='limit')throw e;throw invalid()}finally{plain?.fill(0)}
}
