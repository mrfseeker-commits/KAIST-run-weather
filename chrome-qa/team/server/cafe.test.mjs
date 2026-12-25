// No sockets, browser credentials, or real photos. All operations use the
// injected stub. The generated OAuth URL is data only and is never fetched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createHash,randomBytes} from 'node:crypto';
import {createCafe} from './cafe.mjs';

const hex=(n=32)=>randomBytes(n).toString('hex');
const origin='https://operator.example.test';
const device=()=>({id:hex(16),token:hex(),seq:3});
const article={club:30488045,board:17,confirmed:true,visibility:'members',
  title:'가상 제목',body:'가상 회원',photo:['/9j/AAAA','/9j/AAAB']};
const digest=({title,body,photo})=>createHash('sha256').update(JSON.stringify([title,body,photo])).digest('hex');

function setup(){
  const x=device(),y=device(),grants=[x,y],calls=[];
  let time=1000;
  const service={dispatch({op,id,token,known}){
    assert.equal(op,'read');
    const grant=grants.find(d=>d.id===id&&d.token===token);
    if(!grant)return {ok:false,code:'denied'};
    return grant.seq===known?{ok:true,id,seq:grant.seq,unchanged:true}:
      {ok:true,id,seq:grant.seq,box:'do-not-return'};
  }};
  const handlers={
    begin(){
      const state=hex();
      return {ok:true,url:'https://nid.naver.com/oauth2.0/authorize?state='+state,state,proof:hex()};
    },
    login:()=>({ok:true,user:'가상 운영진',session:hex(),expires:time+1200000}),
    prepare:()=>({ok:true,ticket:hex(),board:17,user:'가상 운영진',maxPhotos:5}),
    publish:()=>({ok:true,articleId:123,duplicate:false}),
    logout:()=>({ok:true})
  };
  const relay=async(action,fields)=>{
    calls.push({action,fields});
    return {...await handlers[action](fields),unwanted:'secret-should-not-escape'};
  };
  const handler=createCafe(service,{origin,relay,now:()=>time});
  async function http(payload,options={}){
    const req=Readable.from([Buffer.from(JSON.stringify(payload))]);
    Object.assign(req,{url:'/api/cafe',method:'POST',headers:{origin,'content-type':'application/json'},...options});
    const res={headers:{},setHeader(k,v){this.headers[k]=v},end(data){this.body=JSON.parse(data)}};
    await (options.handler||handler)(req,res);
    assert.equal(res.headers['Cache-Control'],'no-store');
    assert.doesNotMatch(JSON.stringify(res.body),/do-not-return|secret-should-not-escape/);
    return res;
  }
  const call=async(action,fields={},proof=x)=>(await http({proof,action,fields})).body;
  async function login(who=x){
    const start=await call('begin',{},who);
    assert.equal(start.ok,true);
    const login=await call('login',{state:start.state,proof:start.proof,code:'synthetic'},who);
    assert.equal(login.ok,true);
    return login;
  }
  async function prepare(who=x,draft=article){
    const {session}=await login(who);
    const p=await call('prepare',{session,digest:digest(draft)},who);
    assert.equal(p.ok,true);
    return {...draft,ticket:p.ticket,session};
  }
  return {x,y,call,http,handlers,grants,login,prepare,service,calls,advance:ms=>time+=ms};
}

test('login and explicitly confirmed publication, no device proof or extra metadata forwarded',async()=>{
  const a=setup(),p=await a.prepare();
  const result=await a.call('publish',p);
  assert.deepEqual(result,{ok:true,articleId:123,duplicate:false});
  assert.deepEqual(a.calls.map(x=>x.action),['begin','login','prepare','publish']);
  assert.deepEqual(a.calls[0].fields,{});
  assert.deepEqual(Object.keys(a.calls[1].fields).sort(),['code','proof','state']);
  const {session,ticket}=a.calls[3].fields;
  assert.notEqual(session,p.session);assert.notEqual(ticket,p.ticket);
  assert.deepEqual(a.calls[2].fields,{session,digest:digest(article)});
  assert.deepEqual(a.calls[3].fields,{...p,session,ticket});
  const sent=JSON.stringify(a.calls);
  assert.ok(!sent.includes(a.x.token)&&!sent.includes(a.x.id));
  assert.equal((await a.call('publish',p)).ok,false);
  assert.equal(a.calls.length,4);
});

test('single photo, duplicate outcome and only one relay call for simultaneous requests',async()=>{
  const a=setup(),p=await a.prepare(a.x,{...article,photo:'/9j/AAAA'});
  a.handlers.publish=async()=>{await new Promise(r=>setImmediate(r));return {ok:true,articleId:456,duplicate:true}};
  const replies=await Promise.all([a.call('publish',p),a.call('publish',p)]);
  assert.equal(replies.filter(r=>r.ok).length,1);
  assert.deepEqual(replies.find(r=>r.ok),{ok:true,articleId:456,duplicate:true});
  assert.equal(a.calls.filter(c=>c.action==='publish').length,1);
});

test('no relay for unauthorized, stale or malformed device proof or missing callback configuration',async()=>{
  const a=setup();
  for(const proof of [null,{}, {...a.x,seq:2},{...a.x,token:hex()},{...a.x,id:a.y.id},
      {...a.x,role:'owner'},{...a.x,seq:0}]){
    assert.equal((await a.call('begin',{},proof)).ok,false);
  }
  const none=createCafe(a.service,{origin});
  assert.equal((await a.http({proof:a.x,action:'begin',fields:{}},{handler:none})).body.ok,false);
  assert.equal(a.calls.length,0);
});

test('OAuth challenge and session are device-bound, single use, logout invalidates ticket',async()=>{
  const a=setup(),start=await a.call('begin');
  const auth={state:start.state,proof:start.proof,code:'synthetic'};
  assert.equal((await a.call('login',auth,a.y)).ok,false);
  assert.equal((await a.call('login',{...auth,proof:hex()})).ok,false);
  const login=await a.call('login',auth);
  assert.deepEqual(Object.keys(login).sort(),['expires','ok','session','user']);
  assert.equal((await a.call('login',auth)).ok,false);
  const {session}=login;
  assert.equal((await a.call('prepare',{session,digest:digest(article)},a.y)).ok,false);
  const {ticket}=await a.call('prepare',{session,digest:digest(article)});
  assert.equal((await a.call('publish',{...article,ticket,session},a.y)).ok,false);
  assert.deepEqual(await a.call('logout',{session}),{ok:true});
  assert.equal((await a.call('publish',{...article,ticket,session})).ok,false);
  assert.deepEqual(a.calls.map(x=>x.action),['begin','login','prepare','logout']);
});

test('tampering with any confirmed field, digest, scope, ticket or target is rejected before relay',async()=>{
  const a=setup(),p=await a.prepare();
  for(const patch of [{confirmed:false},{confirmed:1},{board:18},{club:1},{visibility:'public'},
      {title:'변경'},{body:'변경'},{photo:[...article.photo].reverse()},{session:hex()},{ticket:hex()},
      {role:'owner'},{proof:a.x}]){
    assert.equal((await a.call('publish',{...p,...patch})).ok,false);
  }
  assert.equal(a.calls.length,3);
  assert.equal((await a.call('publish',p)).ok,true);
});

test('invalid or oversized photo collections are rejected even if the prepared digest matches',async()=>{
  for(const photo of ['',[],['invalid.jpeg'],Array(6).fill('/9j/'),'/9j/'+'a'.repeat(7000000)]){
    const a=setup(),p=await a.prepare(a.x,{...article,photo});
    assert.equal((await a.call('publish',p)).ok,false);
    assert.equal(a.calls.length,3);
  }
});

test('ticket expires at three minutes, roster revision change and revocation prevent publishing',async()=>{
  for(const reason of ['expired','seq','revoked']){
    const a=setup(),p=await a.prepare(),old={...a.x};
    if(reason==='expired')a.advance(180000);
    if(reason==='seq')a.x.seq++;
    if(reason==='revoked')a.grants.shift();
    assert.equal((await a.call('publish',p)).ok,false);
    assert.equal((await a.call('publish',p,old)).ok,false);
    assert.equal(a.calls.length,3);
  }
});

test('server session TTL and prepare metadata checks prevent a publish ticket',async()=>{
  for(const bad of [{board:18},{user:'다른 사람'},{maxPhotos:9},{ticket:'bad'}]){
    const a=setup(),{session}=await a.login(),old=a.handlers.prepare;
    a.handlers.prepare=()=>({...old(),...bad});
    assert.equal((await a.call('prepare',{session,digest:digest(article)})).ok,false);
    a.advance(1200000);
    assert.equal((await a.call('prepare',{session,digest:digest(article)})).ok,false);
    assert.equal(a.calls.length,3);
  }
});

test('uncertain relay outcomes never trigger automatic retry or echo private relay errors',async()=>{
  for(const publish of [()=>{throw Error('secret-should-not-escape')},()=>({ok:true}),
      ()=>({ok:false,error:'secret-should-not-escape',uncertain:true})]){
    const a=setup(),p=await a.prepare();
    a.handlers.publish=publish;
    const result=await a.call('publish',p);
    assert.equal(result.ok,false);assert.equal(result.uncertain,true);assert.match(result.error,/카페/);
    assert.equal((await a.call('publish',p)).ok,false);
    assert.equal(a.calls.length,4);
  }
});

test('accept only the same-origin JSON POST endpoint and exact payload keys',async()=>{
  const a=setup(),payload={proof:a.x,action:'begin',fields:{}};
  for(const [options,status] of [
    [{url:'/api/cafe?foo'},404],[{method:'GET'},405],[{headers:{origin:'https://other.test'}},403],
    [{headers:{origin,'content-type':'text/plain'}},415],
    [{headers:{origin,'content-type':'application/json','content-length':'36000001'}},413]
  ])assert.equal((await a.http(payload,options)).statusCode,status);
  assert.equal((await a.http({...payload,role:'owner'})).body.ok,false);
  assert.equal((await a.call('begin',{extra:1})).ok,false);
  assert.equal(a.calls.length,0);
});

test('upstream Naver proofs, session and tickets never leave the application server',async()=>{
  const a=setup(),raw={proof:hex(),session:hex(),ticket:hex()};
  for(const [op,key] of [['begin','proof'],['login','session'],['prepare','ticket']]){
    const perform=a.handlers[op];a.handlers[op]=()=>({...perform(),[key]:raw[key]});
  }
  const first=await a.call('begin');
  assert.notEqual(first.proof,raw.proof);
  const post=await a.prepare();
  assert.notEqual(post.session,raw.session);assert.notEqual(post.ticket,raw.ticket);
  assert.ok((await a.call('publish',post)).ok);
  assert.equal(a.calls.find(c=>c.action==='login').fields.proof,raw.proof);
  const sent=a.calls.at(-1).fields;
  assert.equal(sent.session,raw.session);assert.equal(sent.ticket,raw.ticket);
});
