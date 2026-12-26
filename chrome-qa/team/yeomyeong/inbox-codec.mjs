// Private review proposals, separate from the read-only roster envelope.
// This module has no network, filesystem, storage or logging dependencies.
const utf=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const MAX_BOX=100000, IV=12, AUTH=16, JPEG='data:image/jpeg;base64,';
const reasons=new Set(['new','correct','missing','low','alternate']);
const invalid=()=>Object.assign(Error('검토 요청 형식이나 연결 정보를 확인하세요.'),{code:'proposal_data'});
function check(ok){if(!ok)throw invalid()}
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
function binary(value,length){
  check(hex(value,length));
  return Uint8Array.from(value.match(/../g),x=>parseInt(x,16));
}
function base64(data){
  let s='';
  for(let i=0;i<data.length;i+=24576)s+=btoa(String.fromCharCode(...data.subarray(i,i+24576)));
  return s;
}
function decode(value,max=MAX_BOX){
  check(typeof value==='string'&&value.length>0&&value.length<=max&&value.length%4===0&&
    !/[^A-Za-z0-9+/=]/.test(value));
  const raw=atob(value);
  check(btoa(raw)===value);
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
function canonicalName(name){
  check(typeof name==='string'&&name.length<=48&&name.normalize('NFC').trim().replace(/\s+/gu,' ')===name&&
    /[\p{L}\p{N}]/u.test(name)&&!/[,，、|;/\\<>\p{Cc}\p{Cf}\p{Cs}?？]/u.test(name)&&
    !['확인 전','미확인','미등록','보류','미검출','prototype'].includes(name)&&!(name in Object.prototype));
  return name;
}
function unit(v){
  check(Array.isArray(v)&&v.length===128);
  const values=[];
  for(let i=0;i<128;i++){
    check(Object.hasOwn(v,i)&&Number.isFinite(v[i]));
    values.push(v[i]);
  }
  check(Math.abs(Math.hypot(...values)-1)<0.001);
  return values;
}
// Parse only ordinary camera-free, baseline single-scan canvas thumbnails.
// Verify segment bounds and dimensions before an optional browser decode.
// EXIF, embedded thumbnails, comments, extra images and trailing bytes fail.
function jpeg(bytes){
  const word=i=>bytes[i]*256+bytes[i+1];
  check(word(0)===0xffd8);
  let pos=2,components=0,quant=false,huffman=false,profile=false;
  const codes=new Set();
  while(pos+4<=bytes.length){
    check(bytes[pos++]===255);
    const marker=bytes[pos++],length=word(pos),end=pos+length;
    check(length>=2&&end<=bytes.length);
    if(marker===0xe0){
      check(length===16&&String.fromCharCode(...bytes.subarray(pos+2,pos+7))==='JFIF\0'&&word(end-2)===0);
    }else if(marker===0xe2){
      // Some canvas encoders include one colour profile. No EXIF or comments.
      check(!profile&&length>=144&&length<=4112&&
        String.fromCharCode(...bytes.subarray(pos+2,pos+14))==='ICC_PROFILE\0'&&
        word(pos+14)===0x0101&&word(pos+16)===0&&word(pos+18)===length-16&&
        String.fromCharCode(...bytes.subarray(pos+52,pos+56))==='acsp');
      profile=true;
    }else if(marker===0xdb){
      for(let i=pos+2;i<end;){
        check(bytes[i++]<=3&&i+64<=end);
        for(let j=0;j<64;j++)check(bytes[i++]>0);
        quant=true;
      }
    }else if(marker===0xc4){
      for(let i=pos+2;i<end;){
        check(i+17<=end&&[0,1,2,3,16,17,18,19].includes(bytes[i++]));
        let count=0,left=1;
        for(let j=0;j<16;j++){
          const n=bytes[i++];count+=n;left=2*left-n;check(left>=0);
        }
        check(count>0&&count<=256&&i+count<=end);i+=count;huffman=true;
      }
    }else if(marker===0xc0){
      check(!components&&length>=11&&bytes[pos+2]===8&&word(pos+3)===144&&word(pos+5)===144);
      components=bytes[pos+7];
      check((components===1||components===3)&&length===8+components*3);
      for(let i=pos+8;i<end;i+=3){
        check(!codes.has(bytes[i])&&[0x11,0x12,0x21,0x22].includes(bytes[i+1])&&bytes[i+2]<=3);
        codes.add(bytes[i]);
      }
    }else if(marker===0xda){
      check(components&&quant&&huffman&&length===6+2*components&&bytes[pos+2]===components);
      for(let i=pos+3;i<end-3;i+=2)check(codes.delete(bytes[i])&&(bytes[i+1]&0xcc)===0);
      check(bytes[end-3]===0&&bytes[end-2]===63&&bytes[end-1]===0);
      check(end+2<bytes.length&&word(bytes.length-2)===0xffd9);
      // An FF byte in this single entropy scan must be byte-stuffed.
      for(let i=end;i<bytes.length-2;i++)if(bytes[i]===255)check(bytes[++i]===0);
      return;
    }else throw invalid();
    pos=end;
  }
  throw invalid();
}
async function thumbnail(crop){
  check(typeof crop==='string'&&crop.length<75000&&crop.startsWith(JPEG));
  const data=decode(crop.slice(JPEG.length),75000);
  try{
    jpeg(data);
    if(typeof createImageBitmap==='function'&&typeof Blob==='function'){
      const image=await createImageBitmap(new Blob([data],{type:'image/jpeg'}));
      try{check(image.width===144&&image.height===144)}finally{image.close()}
    }
  }finally{data.fill(0)}
}
async function validate(input){
  const fields=['name','binding','reason','consent','vec','crop','quality'];
  check(object(input)&&Reflect.ownKeys(input).length===fields.length&&fields.every(k=>Object.hasOwn(input,k)));
  const {name,binding,reason,consent,vec,crop,quality}=input;
  check(consent===true&&reasons.has(reason)&&(reason==='new'?binding==='':hex(binding,64)));
  check(Number.isInteger(quality)&&quality>=0&&quality<=100);
  const clean={name:canonicalName(name),binding,reason,consent,vec:unit(vec),crop,quality};
  await thumbnail(crop);
  return clean;
}
function context({id,seq,rid}){
  check(hex(id,32)&&hex(rid,32)&&Number.isSafeInteger(seq)&&seq>0);
  return {id,additionalData:utf.encode(JSON.stringify(['yeomyeong/team/proposal/v1',id,seq,rid]))};
}
async function aesKey(key,id,usage){
  const raw=binary(key,64);
  try{
    const secret=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);
    return await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:binary(id,32),
      info:utf.encode('yeomyeong/team/proposal/aes/v1')},secret,{name:'AES-GCM',length:256},false,[usage]);
  }finally{raw.fill(0)}
}
export async function sealProposal(key,meta,payload){
  let clear;
  try{
    const {id,additionalData}=context(meta);
    clear=utf.encode(JSON.stringify(await validate(payload)));
    check(4*Math.ceil((clear.length+IV+AUTH)/3)<=MAX_BOX);
    const iv=crypto.getRandomValues(new Uint8Array(IV));
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData,tagLength:128},
      await aesKey(key,id,'encrypt'),clear);
    const data=new Uint8Array(IV+cipher.byteLength);data.set(iv);data.set(new Uint8Array(cipher),IV);
    return base64(data);
  }catch{throw invalid()}finally{clear?.fill(0)}
}
export async function openProposal(key,meta){
  let clear;
  try{
    const {id,additionalData}=context(meta),bytes=decode(meta.box);
    check(bytes.length>IV+AUTH);
    clear=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,IV),
      additionalData,tagLength:128},await aesKey(key,id,'decrypt'),bytes.subarray(IV)));
    const text=decoder.decode(clear),result=await validate(JSON.parse(text));
    check(JSON.stringify(result)===text);
    return result;
  }catch{throw invalid()}finally{clear?.fill(0)}
}

// Bind the exact persisted recognition inputs. Derived scores, aliases and
// roster-level history are not part of a member revision.
export async function memberBinding(secret,member){
  let raw,clear;
  try{
    const {id,name,base,added}=member;
    check(hex(id,32)&&Array.isArray(added)&&added.length<=40);
    let seed=null;
    if(base!==null){
      check(object(base)&&Number.isSafeInteger(base.count)&&base.count>0&&base.count<=100000&&
        Array.isArray(base.refs)&&[1,2].includes(base.refs.length));
      seed={count:base.count,refs:Array.from(base.refs,unit)};
    }
    const ids=new Set();
    const samples=Array.from(added,item=>{
      check(object(item)&&hex(item.id,32)&&!ids.has(item.id)&&typeof item.date==='string'&&
        /^\d{4}-\d{2}-\d{2}$/.test(item.date));
      ids.add(item.id);
      return {id:item.id,date:item.date,vec:unit(item.vec)};
    });
    // Match gallery equality: sample identity matters, display order does not.
    samples.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    const canonical={id,name:canonicalName(name),base:seed,added:samples};
    raw=binary(secret,64);
    clear=utf.encode('yeomyeong/team/proposal/member/v1\0'+JSON.stringify(canonical));
    const key=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const digest=await crypto.subtle.sign('HMAC',key,clear);
    return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
  }catch{throw invalid()}finally{raw?.fill(0);clear?.fill(0)}
}
export function similarity(v,w){
  check(v?.length===128&&w?.length===128);
  let dot=0,a=0,b=0;
  for(let i=0;i<128;i++){
    check(Number.isFinite(v[i])&&Number.isFinite(w[i]));
    dot+=v[i]*w[i];a+=v[i]*v[i];b+=w[i]*w[i];
  }
  const denominator=Math.sqrt(a*b);
  check(Number.isFinite(denominator)&&denominator>0);
  return Math.max(-1,Math.min(1,dot/denominator));
}
// A heuristic, not an identity or probability score. Measure luminance
// deviation, RMS Laplacian and the original face size before resampling.
export function qualityScore(rgba,width,height,originalWidth){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<40||height<40||
     width>4096||height>4096||!Number.isFinite(originalWidth)||originalWidth<40||
     rgba?.length!==width*height*4)return 0;
  const n=width*height,luma=new Float32Array(n);
  let sum=0,sum2=0;
  for(let i=0;i<n;i++){
    const k=i*4,y=(.299*rgba[k]+.587*rgba[k+1]+.114*rgba[k+2])*rgba[k+3]/255;
    if(!Number.isFinite(y)||y<0||y>255.0001)return 0;
    luma[i]=y;sum+=y;sum2+=y*y;
  }
  const contrast=Math.sqrt(Math.max(0,sum2/n-(sum/n)**2));
  if(contrast<5)return 0;
  let power=0;
  for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++){
    const i=y*width+x;
    const lap=4*luma[i]-luma[i-1]-luma[i+1]-luma[i-width]-luma[i+width];
    power+=lap*lap;
  }
  const sharpness=Math.sqrt(power/((width-2)*(height-2)));
  if(sharpness<.8)return 0;
  const detail=Math.min(1,sharpness/18),range=Math.min(1,contrast/50);
  const size=Math.min(1,originalWidth/100);
  return Math.round(100*Math.sqrt(detail*range)*(.45+.55*size));
}
