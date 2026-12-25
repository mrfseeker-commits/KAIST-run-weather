// Device authorization is local. The injected relay receives only the named
// Naver operation and its own fields. No external transport is enabled here.
import {createHash,randomBytes} from 'node:crypto';

const handle=()=>randomBytes(32).toString('hex');
const MINUTE=60000, MAX_BYTES=36_000_000;
const text=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n&&s.isWellFormed()&&!!s.trim();
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const keys=(obj,fields)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===fields.length&&fields.every(k=>Object.hasOwn(obj,k));
const fail=()=>({ok:false,error:'카페 요청을 처리하지 못했습니다. 권한과 입력 내용을 확인하세요.'});
const loginAgain=()=>({ok:false,error:'네이버에 다시 로그인해 주세요.'});
const denied=()=>({ok:false,error:'기기 권한 또는 명단이 변경되었습니다. 최신 명단을 확인하세요.'});
const uncertain=()=>({ok:false,uncertain:true,error:'등록 결과를 확인하지 못했습니다. 다시 보내기 전에 카페에서 확인해 주세요.'});
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');

function photoOK(photo){
  const list=Array.isArray(photo)?photo:[photo];
  if(!list.length||list.length>5)return false;
  return list.every(s=>typeof s==='string'&&s.length<=7_000_000&&s.length%4===0&&
    s.startsWith('/9j/')&&/^[A-Za-z0-9+/]+={0,2}$/.test(s));
}
function beginOK(r){
  if(!text(r.url,8192)||!hex(r.state)||!hex(r.proof)||r.state===r.proof||r.url.includes(r.proof))return false;
  const u=new URL(r.url);
  return u.origin==='https://nid.naver.com'&&u.pathname==='/oauth2.0/authorize'&&
    !u.username&&!u.password&&!u.hash&&u.searchParams.getAll('state').length===1&&
    u.searchParams.get('state')===r.state;
}
function validPost(f){
  return keys(f,['ticket','confirmed','session','club','board','visibility','title','body','photo'])&&
    hex(f.ticket)&&f.confirmed===true&&f.club===30488045&&f.board===17&&f.visibility==='members'&&
    text(f.title,100)&&text(f.body,12000)&&photoOK(f.photo);
}

export function createCafe(service,{origin,relay=async()=>fail(),now=Date.now}={}){
  const starts=new Map(),sessions=new Map(),spent=new Map();
  function permitted(p){
    const r=service.dispatch({op:'read',id:p.id,token:p.token,known:p.seq});
    return r?.ok===true&&r.unchanged===true&&r.seq===p.seq&&r.id===p.id;
  }
  function expire(time){
    for(const [id,b] of starts)if(b.expires<=time)starts.delete(id);
    for(const [id,s] of sessions){
      if(s.expires<=time)sessions.delete(id);
      else if(s.ticket&&s.ticket.expires<=time)s.ticket=null;
    }
    for(const [k,end] of spent)if(end<=time)spent.delete(k);
  }
  async function request(body){
    if(!keys(body,['proof','action','fields']))return fail();
    const {proof:p,action,fields:f}=body;
    if(!keys(p,['id','token','seq'])||typeof p.id!=='string'||!/^[0-9a-f]{32}$/.test(p.id)||
        !hex(p.token)||!Number.isSafeInteger(p.seq)||p.seq<1||!permitted(p))return denied();
    const {id,seq}=p,time=now();
    expire(time);
    if(action==='begin'){
      if(!keys(f,[]))return fail();
      const r=await relay('begin',{});
      if(r?.ok!==true||!beginOK(r)||!permitted(p))return fail();
      const challenge=handle();
      starts.set(id,{state:r.state,challenge,upstream:r.proof,seq,expires:now()+3*MINUTE});
      return {ok:true,url:r.url,state:r.state,proof:challenge};
    }
    if(action==='login'){
      const start=starts.get(id);
      // f.proof is the relay's OAuth challenge, distinct from body.proof.
      if(!keys(f,['state','proof','code'])||!start||start.seq!==seq||start.state!==f.state||
         start.challenge!==f.proof||!text(f.code,2048))return loginAgain();
      starts.delete(id);
      const r=await relay('login',{state:f.state,proof:start.upstream,code:f.code});
      const at=now();
      if(r?.ok!==true||!text(r.user,256)||!text(r.session,2048)||!Number.isSafeInteger(r.expires)||
          r.expires<=at||!permitted(p))return loginAgain();
      const session={user:r.user,session:handle(),expires:Math.min(r.expires,at+20*MINUTE)};
      sessions.set(id,{...session,upstream:r.session});
      return {ok:true,...session};
    }
    const s=sessions.get(id);
    if(!s||s.session!==f?.session)return loginAgain();
    if(action==='logout'){
      if(!keys(f,['session']))return fail();
      sessions.delete(id);starts.delete(id);
      const r=await relay('logout',{session:s.upstream});
      return r?.ok===true?{ok:true}:fail();
    }
    if(action==='prepare'){
      if(!keys(f,['session','digest'])||!hex(f.digest))return fail();
      s.ticket=null;
      const r=await relay('prepare',{session:s.upstream,digest:f.digest});
      const at=now();
      if(r?.ok!==true||r.board!==17||r.user!==s.user||r.maxPhotos!==5||!hex(r.ticket)||
         spent.has(r.ticket)||sessions.get(id)!==s||s.expires<=at||!permitted(p))return fail();
      s.ticket={value:handle(),upstream:r.ticket,digest:f.digest,seq,expires:Math.min(s.expires,at+3*MINUTE)};
      return {ok:true,ticket:s.ticket.value,board:17,user:s.user,maxPhotos:5};
    }
    if(action!=='publish'||!validPost(f))return fail();
    const ticket=s.ticket;
    if(!ticket||ticket.seq!==seq||ticket.value!==f.ticket||spent.has(ticket.upstream)||
       ticket.digest!==sha(JSON.stringify([f.title,f.body,f.photo]))||ticket.expires<=now())return fail();
    // Consume before awaiting the relay. A timeout never allows a replay.
    if(!permitted(p))return denied();
    s.ticket=null;spent.set(ticket.upstream,s.expires);
    try{
      const r=await relay('publish',{session:s.upstream,ticket:ticket.upstream,confirmed:true,club:30488045,
        board:17,visibility:'members',title:f.title,body:f.body,photo:f.photo});
      if(r?.ok===false&&r.uncertain!==true)return fail();
      if(r?.ok!==true||!Number.isSafeInteger(r.articleId)||r.articleId<1)return uncertain();
      return {ok:true,articleId:r.articleId,duplicate:r.duplicate===true};
    }catch{return uncertain()}
  }

  return async (req,res)=>{
    const send=(status,payload)=>{
      res.statusCode=status;
      res.end(JSON.stringify(payload));
    };
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    try{
      if(req.url!=='/api/cafe')return send(404,fail());
      if(req.method!=='POST')return send(405,fail());
      if(!origin||origin==='null'||req.headers.origin!==origin)return send(403,fail());
      if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')||
         ![undefined,'identity'].includes(req.headers['content-encoding']))return send(415,fail());
      if(Number(req.headers['content-length'])>MAX_BYTES)return send(413,fail());
      const chunks=[];let bytes=0;
      for await(const chunk of req.iterator({destroyOnReturn:false})){
        bytes+=chunk.length;
        if(bytes>MAX_BYTES){req.resume();return send(413,fail())}
        chunks.push(chunk);
      }
      let payload;
      try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes)))}
      catch{return send(400,fail())}
      return send(200,await request(payload));
    }catch{
      if(!res.headersSent&&!res.destroyed)return send(200,fail());
    }
  };
}
