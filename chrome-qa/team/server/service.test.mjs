// node --test team/server/service.test.mjs
// Ephemeral local SQLite stores, random synthetic credentials, no sockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {createService,createHandler,initOwner} from './service.mjs';

const token=()=>randomBytes(32).toString('hex');
const box=()=>randomBytes(72).toString('base64');
const device=()=>({id:randomBytes(16).toString('hex'),invite:token(),access:token(),box:box()});
const ok=version=>({ok:true,version});
const err=code=>({ok:false,code});
const denied=err('denied'),invalid=err('invalid'),conflict=err('conflict');

function setup(t){
  const dir=mkdtempSync(fileURLToPath(new URL('./test-db-',import.meta.url)));
  const database=dir+'/test.sqlite',owner=token();
  let time=5000;
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.deepEqual(initOwner(database,owner),ok(0));
  const open=()=>{
    const service=createService({database,now:()=>time});
    t.after(()=>service.close());return service;
  };
  const service=open(),request=service.dispatch,admin=(op,rest={})=>request({op,token:owner,...rest});
  const list=()=>admin('list');
  const invite=(d,expected,label='가상 기기')=>admin('invite',{id:d.id,label,invite:d.invite,expected});
  const publish=(ds,expected,tag=token())=>admin('publish',{expected,tag,items:ds.map(({id,box})=>({id,box}))});
  const redeem=(d,newToken=d.access)=>request({op:'redeem',token:d.invite,id:d.id,newToken});
  const read=(d,known=0)=>request({op:'read',token:d.access,id:d.id,known});
  const revoke=(d,expected)=>admin('revoke',{id:d.id,expected});
  const inspect=fn=>{
    const db=new DatabaseSync(database);
    try{return fn(db)}finally{db.close()}
  };
  return {owner,service,database,request,admin,invite,publish,redeem,read,revoke,list,open,inspect,
          advance:ms=>{time+=ms}};
}

test('one owner only, no role override, status fields only',t=>{
  const a=setup(t),d=device();
  assert.deepEqual(initOwner(a.database,token()),conflict);
  assert.deepEqual(initOwner(a.database,'invalid'),invalid);
  assert.deepEqual(a.list(),{ok:true,version:0,tag:'',devices:[]});
  assert.deepEqual(a.request({op:'list',token:token()}),denied);
  assert.deepEqual(a.request({op:'list',token:a.owner,role:'owner'}),invalid);
  assert.deepEqual(a.invite(d,0,'  시험  기기  '),ok(1));
  assert.deepEqual(a.list(),{ok:true,version:1,tag:'',devices:[
    {id:d.id,label:'시험 기기',active:false,expires:905000,seq:0}]});
  assert.deepEqual(a.invite({...d,invite:token()},1),conflict);
  assert.deepEqual(a.invite({...device(),invite:a.owner},1),conflict);
});

test('redeem only after publish, no second redemption, read only own snapshot',t=>{
  const a=setup(t),x=device(),y=device(),tag=token();
  assert.deepEqual(a.invite(x,0),ok(1));assert.deepEqual(a.invite(y,1),ok(2));
  assert.deepEqual(a.redeem(x),err('pending'));
  assert.deepEqual(a.publish([x,y],2,tag),ok(3));
  assert.deepEqual(a.redeem(x,x.invite),conflict);assert.deepEqual(a.redeem(x,y.invite),conflict);
  assert.deepEqual(a.redeem(x),ok(4));assert.deepEqual(a.redeem(x,token()),denied);
  assert.deepEqual(a.redeem(y),ok(5));
  assert.deepEqual(a.read(x),{ok:true,id:x.id,seq:3,tag,box:x.box});
  assert.deepEqual(a.read(y,3),{ok:true,id:y.id,seq:3,tag,unchanged:true});
  assert.deepEqual(a.read({...x,id:y.id}),denied);
  assert.deepEqual(a.read({...x,access:x.invite}),denied);
  assert.deepEqual(a.read({...x,access:a.owner}),denied);
  const status=a.list();
  assert.equal(status.version,5);assert.equal(status.tag,tag);
  for(const d of status.devices)assert.deepEqual(d,{id:d.id,label:'가상 기기',active:true,expires:0,seq:3});
  x.box=box();const tag2=token();
  assert.deepEqual(a.publish([y,x],5,tag2),ok(6));
  assert.deepEqual(a.read(x,3),{ok:true,id:x.id,seq:6,tag:tag2,box:x.box});
});

test('wrong credentials cannot list, issue, revoke, publish, redeem or read',t=>{
  const a=setup(t),x=device(),y=device();
  a.invite(x,0);a.invite(y,1);a.publish([x,y],2);a.redeem(x);
  for(const key of [x.access,x.invite,y.invite,token()]){
    for(const op of ['list','invite','revoke','publish']){
      assert.deepEqual(a.request({op,token:key}),denied);
    }
  }
  for(const key of [x.access,a.owner,y.invite,token()]){
    assert.deepEqual(a.request({op:'redeem',token:key,id:x.id,newToken:token()}),denied);
  }
  assert.deepEqual(a.read({...y,access:y.invite}),denied);
  assert.deepEqual(a.read({...x,access:x.access},-1),invalid);
  assert.equal(a.list().version,4);
});

test('all live recipients required once, all values checked before write',t=>{
  const a=setup(t),x=device(),y=device(),z=device(),tag=token();
  a.invite(x,0);a.invite(y,1);a.publish([x,y],2,tag);a.redeem(x);
  const first=a.read(x);
  for(const ds of [[x],[x,x],[x,z],[y,z],[x,y,z],[]]){
    assert.deepEqual(a.publish(ds,4),invalid);
  }
  assert.deepEqual(a.publish([x,y],4,'x'),invalid);
  assert.deepEqual(a.admin('publish',{expected:4,tag,items:[x,y]}),invalid);
  for(const bad of ['','not-a-box',box()+'=',box().replace(/^./,'-'), 'A'.repeat(37)+'B==']){
    assert.deepEqual(a.publish([{...x,box:box()},{...y,box:bad}],4),invalid);
  }
  assert.deepEqual(a.read(x),first);
  assert.equal(a.list().version,4);
});

test('bounded body fields, base64 size and 20-device limit',t=>{
  const a=setup(t),x=device();
  for(const label of ['', '  ','a'.repeat(49),'fake\u0000device'])assert.deepEqual(a.invite(x,0,label),invalid);
  assert.deepEqual(a.invite({...x,id:'A'.repeat(32)},0),invalid);
  assert.deepEqual(a.invite({...x,invite:'F'.repeat(64)},0),invalid);
  assert.deepEqual(a.invite(x,0),ok(1));
  const limit=3*1024*1024;
  assert.deepEqual(a.publish([{...x,box:Buffer.alloc(limit+1).toString('base64')}],1),err('limit'));
  assert.deepEqual(a.publish([{...x,box:Buffer.alloc(limit).toString('base64')}],1),ok(2));
  assert.deepEqual(a.redeem(x),ok(3));
  for(let n=0;n<19;n++)assert.deepEqual(a.invite(device(),3+n),ok(4+n));
  assert.deepEqual(a.invite(device(),22),err('limit'));
  assert.deepEqual(a.revoke(x,22),ok(23));assert.deepEqual(a.invite(device(),23),ok(24));
});

test('expiry prunes ciphertext, leaves active grants intact and prevents ID or token reuse',t=>{
  const a=setup(t),x=device(),y=device();
  a.invite(x,0);a.invite(y,1);a.publish([x,y],2);
  a.advance(15*60000-1);assert.deepEqual(a.redeem(x),ok(4));
  a.advance(1);assert.deepEqual(a.redeem(y),denied);
  assert.equal(a.list().version,5);assert.deepEqual(a.list().devices.map(d=>d.id),[x.id]);
  assert.equal(a.read(x).box,x.box);
  assert.equal(a.inspect(db=>db.prepare('SELECT box FROM team_devices WHERE id=?').get(y.id).box),null);
  assert.deepEqual(a.invite({...y,invite:token()},5),conflict);
  assert.deepEqual(a.invite({...device(),invite:y.invite},5),conflict);
  assert.deepEqual(a.publish([x],5),ok(6));
});

test('immediate revocation of pending and active, no retained plaintext credentials, restart',t=>{
  const a=setup(t),x=device(),y=device();
  a.invite(x,0);a.invite(y,1);a.publish([x,y],2);a.redeem(x);
  assert.deepEqual(a.revoke(y,4),ok(5));assert.deepEqual(a.redeem(y),denied);
  assert.deepEqual(a.revoke(x,5),ok(6));assert.deepEqual(a.read(x),denied);
  assert.equal(a.inspect(db=>db.prepare('SELECT count(*) AS n FROM team_devices WHERE box IS NOT NULL').get().n),0);
  assert.deepEqual(a.invite({...x,invite:token()},6),conflict);
  assert.deepEqual(a.invite({...device(),invite:x.access},6),conflict);
  a.service.close();
  const bytes=readFileSync(a.database);
  for(const key of [a.owner,x.invite,x.access,y.invite])assert.equal(bytes.includes(key),false);
  const b=a.open();
  assert.deepEqual(b.dispatch({op:'read',token:x.access,id:x.id,known:0}),denied);
  assert.deepEqual(b.dispatch({op:'list',token:a.owner}).devices,[]);
});

test('multiple connections use one monotone version, including across restarts',t=>{
  const a=setup(t),x=device(),y=device(),b=a.open();
  assert.deepEqual(a.invite(x,0),ok(1));
  const request={op:'invite',token:a.owner,id:y.id,label:'Y',invite:y.invite,expected:0};
  assert.deepEqual(b.dispatch(request),conflict);
  assert.deepEqual(b.dispatch({...request,expected:1}),ok(2));
  assert.deepEqual(a.publish([x],1),conflict);
  assert.deepEqual(a.revoke(y,1),conflict);
  assert.deepEqual(a.publish([x,y],2),ok(3));
  assert.deepEqual(a.redeem(x),ok(4));
  assert.deepEqual(b.dispatch({op:'redeem',token:x.invite,id:x.id,newToken:token()}),denied);
  b.close();a.service.close();
  assert.equal(a.open().dispatch({op:'read',token:x.access,id:x.id,known:0}).box,x.box);
});

test('database failure during publication rolls back every recipient and leaks no SQL errors',t=>{
  const a=setup(t),x=device(),y=device();
  a.invite(x,0);a.invite(y,1);a.publish([x,y],2);a.redeem(x);a.redeem(y);
  const oldX=a.read(x),oldY=a.read(y);
  a.inspect(db=>db.exec("CREATE TRIGGER fail_second BEFORE UPDATE ON team_devices WHEN OLD.id='"+y.id+"' BEGIN SELECT RAISE(ABORT,'mock'); END;"));
  assert.deepEqual(a.publish([{...x,box:box()},{...y,box:box()}],5),err('internal'));
  assert.deepEqual(a.read(x),oldX);assert.deepEqual(a.read(y),oldY);assert.equal(a.list().version,5);
});

async function fakeHttp(handler,{payload={},url='/api/team',method='POST',headers={},body=JSON.stringify(payload)}={}){
  const req=Readable.from([Buffer.from(body)]);
  Object.assign(req,{url,method,socket:{encrypted:true},headers:{host:'example.test',origin:'https://example.test',
    'content-type':'application/json',...headers}});
  const res={headers:{},setHeader(k,v){this.headers[k]=v},end(s){this.body=s&&JSON.parse(s)}};
  await handler(req,res);return res;
}
test('HTTP requires exact POST endpoint, JSON and a valid same origin, always no-store',async t=>{
  const a=setup(t),handler=createHandler(a.service),payload={op:'list',token:a.owner};
  const response=await fakeHttp(handler,{payload});
  assert.deepEqual(response.body,a.list());assert.equal(response.statusCode,200);
  for(const [options,code] of [
    [{headers:{origin:undefined}},403],[{headers:{origin:'null'}},403],
    [{headers:{origin:'https://other.test'}},403],[{headers:{origin:'http://example.test'}},403],
    [{url:'/api/team?token=x'},404],[{method:'GET'},405],[{body:'{'},400],
    [{headers:{'content-type':'text/plain'}},415],[{headers:{'content-length':'100000000'}},413]
  ]){
    const res=await fakeHttp(handler,{...options,payload});
    assert.equal(res.statusCode,code);assert.equal(res.headers['Cache-Control'],'no-store');
    assert.ok(!JSON.stringify(res.body).includes(a.owner));
  }
});
test('CORS allows the configured static origin and only JSON POST preflight',async t=>{
  const a=setup(t),origin='https://admin.example.test';
  const handler=createHandler(a.service,{origins:[origin,'https://example.test']});
  const headers={origin,'access-control-request-method':'POST','access-control-request-headers':'content-type'};
  const pre=await fakeHttp(handler,{method:'OPTIONS',headers});
  assert.equal(pre.statusCode,204);assert.equal(pre.headers['Access-Control-Allow-Origin'],origin);
  assert.equal((await fakeHttp(handler,{method:'OPTIONS',headers:{...headers,'access-control-request-method':'GET'}})).statusCode,403);
  const post=await fakeHttp(handler,{headers:{origin},payload:{op:'list',token:a.owner}});
  assert.deepEqual(post.body,a.list());
  const refused=await fakeHttp(handler,{headers:{origin:origin+'.bad.test'}});
  assert.equal(refused.statusCode,403);assert.equal(refused.headers['Access-Control-Allow-Origin'],undefined);
});
