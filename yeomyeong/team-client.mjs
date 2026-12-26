import {project,deriveKey,sealBox,tagFor,randomHex} from './team-codec.mjs';
import {openProposal,memberBinding} from './inbox-codec.mjs';
const encoder=new TextEncoder();
import {request,parse,ensure,hex} from './team-transport.mjs';
export {error} from './team-transport.mjs';
// Authentication secret is domain-separated from the offline encryption master.
export async function ownerCredential(text){
  const {type,secret}=parse(text,['type','secret']);
  ensure(type==='ym-owner-v1'&&hex(secret));
  const digest=await crypto.subtle.digest('SHA-256',encoder.encode('ym-owner-auth/v1/'+secret));
  const token=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  return {token,secret};
}
export function controller(credential,send=request){
  const {token,secret}=credential;
  ensure(hex(token)&&hex(secret)&&token!==secret);
  const admin=(op,fields={})=>send({op,token,...fields});
  async function list(){
    const state=await admin('list');
    ensure(Number.isSafeInteger(state.version)&&state.version>=0&&Array.isArray(state.devices));
    return state;
  }
  // Read the team version BEFORE reading the authoritative Drive copy. A
  // local check must never be reused after a concurrent publish succeeds.
  async function publish(readVerified){
    const state=await list(),{devices,version}=state;
    if(!devices.length)return {count:0,version};
    const source=await readVerified();
    ensure(source&&typeof source.validate==='function'&&!source.gallery?.migrated,'changed');
    const dto=project(source.gallery);
    const members=new Map(source.gallery.members.map(p=>[p.name,p]));
    for(const row of dto.rows)row.binding=await memberBinding(secret,members.get(row.name));
    const tag=await tagFor(secret,dto);
    const summary={count:devices.length,members:dto.rows.length,version};
    if(tag===state.tag&&devices.every(d=>d.seq>0))return {...summary,same:true};
    const items=[];
    for(const {id} of devices){
      const key=await deriveKey(secret,id);
      const box=await sealBox(key,id,version+1,tag,dto);
      // A fixed-length IV and tag give equal Base64 sizes for this snapshot on each device.
      if(box.length*devices.length>12*1024*1024)
        throw Object.assign(Error('공유 명단의 전체 전송량이 12 MiB를 넘습니다. 사용하지 않는 기기의 권한을 회수한 뒤 다시 갱신하세요.'),{code:'limit'});
      items.push({id,box});
    }
    ensure(await source.validate(),'changed');
    const result=await admin('publish',{expected:version,items,tag});
    ensure(result.version===version+1,'conflict');
    return {...summary,version:result.version};
  }
  async function invite(label,readVerified){
    label=label.normalize('NFC').trim();
    ensure(label.length>=1&&label.length<=48);
    const state=await list(),id=randomHex(16),invite=randomHex();
    const key=await deriveKey(secret,id);
    await admin('invite',{id,label,invite,expected:state.version});
    try{
      await publish(readVerified);
      const live=(await list()).devices.find(d=>d.id===id);
      ensure(live&&!live.active&&live.seq>0,'conflict');
      return {type:'ym-staff-v1',id,invite,key};
    }catch(e){
      // A failed issuance must never create a usable file.
      try{const s=await list();if(s.devices.some(d=>d.id===id&&!d.active))await revoke(id,s.version)}catch{}
      throw e;
    }
  }
  const revoke=(id,expected)=>admin('revoke',{id,expected});
  async function inbox(){
    const result=await admin('inbox');
    ensure(Array.isArray(result.items)&&result.items.length<=200&&Array.isArray(result.history));
    const items=[];
    for(const item of result.items){
      const {id,rid,seq,label,status,created,expires}=item;
      ensure(hex(id,32)&&hex(rid,32)&&['pending','held','reserved'].includes(status));
      let data=null;
      try{data=await openProposal(await deriveKey(secret,id),item)}catch{}
      items.push({id,rid,seq,label,status,created,expires,data});
    }
    return {items,history:result.history};
  }
  const review=(action,rids,states)=>admin('review',{action,rids,...(states?{states}:{})});
  const finish=(action,batch)=>admin('finish',{action,batch});
  const binding=member=>memberBinding(secret,member);
  return {list,publish,invite,revoke,inbox,review,finish,binding};
}
