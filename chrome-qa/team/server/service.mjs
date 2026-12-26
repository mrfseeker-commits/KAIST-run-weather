// Node.js 24. Only the server opens the database. No client-side decryption
// key or plaintext roster belongs in a request to this service.
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSync, closeSync} from 'node:fs';

const INBOX_TTL = 30 * 24 * 60 * 60 * 1000;
const LEASE = 120000;
const INBOX_MAX = 200, DEVICE_MAX = 25;
// inbox-codec.mjs caps the entire encoded envelope at 100,000 ASCII bytes.
const PROPOSAL_BYTES = 100000 / 4 * 3;
const TTL = 15 * 60 * 1000;
const MAX_DEVICES = 20;
const BOX_BYTES = 3 * 1024 * 1024;
const BOX_CHARS = 4 * Math.ceil(BOX_BYTES / 3);
const BODY_BYTES = MAX_DEVICES * BOX_CHARS + 65536;
const error = code => ({ok:false,code});
const validToken = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const validId = x => typeof x === 'string' && /^[0-9a-f]{32}$/.test(x);
const integer = n => Number.isSafeInteger(n) && n >= 0;
const hash = token => createHash('sha256').update(token,'ascii').digest('hex');
const record = o => !!o && typeof o === 'object' && !Array.isArray(o);
const exact = (o,keys) => record(o) && Object.keys(o).length === keys.length &&
  keys.every(k=>Object.hasOwn(o,k));

const operations = new Map([
  ['propose', ['device',['id','seq','rid','box']]],
  ['inbox',   ['owner',[]]],
  ['review',  ['owner',['action','rids']]],
  ['finish',  ['owner',['batch','action']]],
  ['list',    ['owner',[]]],
  ['invite',  ['owner',['id','label','invite','expected']]],
  ['revoke',  ['owner',['id','expected']]],
  ['publish', ['owner',['expected','tag','items']]],
  ['redeem',  ['invite',['id','newToken']]],
  ['read',    ['device',['id','known']]]
]);

function cleanLabel(value){
  if(typeof value !== 'string' || value.length > 256 || !value.isWellFormed() ||
     /[\p{Cc}\p{Cf}]/u.test(value))return '';
  const label=value.normalize('NFC').trim().replace(/\s+/gu,' ');
  return [...label].length<=48 ? label : '';
}

function boxError(s,max=BOX_BYTES){
  if(typeof s!=='string')return 'invalid';
  if(s.length>4*Math.ceil(max/3))return 'limit';
  if(s.length%4 || s.length<40 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s))return 'invalid';
  // Buffer accepts unpadded or non-canonical input. Check tail padding bits too.
  const tail=s.slice(-4);
  if(Buffer.from(tail,'base64').toString('base64')!==tail)return 'invalid';
  const size=Buffer.byteLength(s,'base64');
  if(size<28)return 'invalid'; // 12-byte IV and 16-byte authentication tag
  if(size>max)return 'limit';
  return null;
}

function open(database){
  // Restrictive permissions on newly created database files, without changing
  // process-wide umask or the permissions of an existing database.
  if(typeof database==='string' && database!==':memory:'){
    closeSync(openSync(database,'a',0o600));
  }
  const db=new DatabaseSync(database,{timeout:5000});
  try{
    db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA secure_delete=ON;
      PRAGMA journal_mode=DELETE;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS team_state(
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        version INTEGER NOT NULL, tag TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS team_devices(
        id TEXT PRIMARY KEY, label TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','active','revoked')),
        expires INTEGER NOT NULL, seq INTEGER NOT NULL, box TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS team_tokens(
        digest TEXT PRIMARY KEY,
        role TEXT NOT NULL CHECK(role IN ('owner','invite','device')),
        device TEXT REFERENCES team_devices(id),
        CHECK((role='owner')=(device IS NULL)),
        UNIQUE(role,device)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS team_inbox(
        rid TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES team_devices(id),
        seq INTEGER NOT NULL, box TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
        held INTEGER NOT NULL DEFAULT 0 CHECK(held IN (0,1)), batch TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS team_inbox_batch ON team_inbox(batch);
      CREATE TABLE IF NOT EXISTS team_batches(
        batch TEXT PRIMARY KEY, size INTEGER NOT NULL, deadline INTEGER NOT NULL,
        outcome TEXT CHECK(outcome IN ('approve','release','cancel')), finished INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS team_decisions(
        rid TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('approved','rejected','expired','revoked')),
        at INTEGER NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS team_one_owner ON team_tokens(role) WHERE role='owner';
    `);
    return db;
  }catch(e){db.close();throw e}
}

// The digest of a consumed or retired credential remains reserved permanently.
// Its role must match the device's current state on every request.
function transaction(db,fn){
  try{
    db.exec('BEGIN IMMEDIATE');
    const result=fn();
    db.exec('COMMIT');
    return result;
  }catch{
    if(db.isTransaction)try{db.exec('ROLLBACK')}catch{}
    return error('internal');
  }
}

export function initOwner(database,adminToken){
  if(!validToken(adminToken))return error('invalid');
  let db;
  try{
    db=open(database);
    return transaction(db,()=>{
      if(db.prepare('SELECT 1 FROM team_state').get())return error('conflict');
      db.prepare("INSERT INTO team_tokens(digest,role,device) VALUES(?,'owner',NULL)").run(hash(adminToken));
      db.exec("INSERT INTO team_state VALUES(1,0,'')");
      return {ok:true,version:0};
    });
  }catch{return error('internal')}finally{db?.close()}
}

// Every entry point, including timer cleanup, runs in the caller's SQLite
// BEGIN IMMEDIATE transaction. A batch owns every selected row or none of them.
// The queue never advances the roster version or receives a decryption key.
function createInbox(db){
  const stmt=sql=>db.prepare(sql);
  const find=stmt('SELECT device,seq,batch,held FROM team_inbox WHERE rid=?');
  const matches=stmt('SELECT 1 FROM team_inbox WHERE rid=? AND box=?');
  const decided=stmt('SELECT 1 FROM team_decisions WHERE rid=?');
  const decision=stmt('INSERT INTO team_decisions(rid,status,at) VALUES(?,?,?)');
  const remove=stmt('DELETE FROM team_inbox WHERE rid=?');
  const close=stmt('UPDATE team_batches SET outcome=?,finished=? WHERE batch=? AND outcome IS NULL');
  const unlock=stmt('UPDATE team_inbox SET batch=NULL WHERE batch=?');
  const hold=stmt('UPDATE team_inbox SET held=1 WHERE rid=? AND batch IS NULL AND held=0');
  const reserve=stmt('UPDATE team_inbox SET batch=? WHERE rid=? AND batch IS NULL');
  const current=stmt("SELECT seq FROM team_devices WHERE id=? AND state='active'");
  const pending=stmt(`SELECT q.device AS id,q.seq,q.rid,q.box,q.created,q.expires,d.label,
      CASE WHEN q.batch IS NOT NULL THEN 'reserved' WHEN q.held THEN 'held' ELSE 'pending' END AS status
      FROM team_inbox q JOIN team_devices d ON q.device=d.id WHERE d.state='active'
      ORDER BY q.created,q.rid`);
  const history=stmt('SELECT rid,status,at FROM team_decisions ORDER BY at DESC,rowid DESC LIMIT 100');
  const overdue=stmt('SELECT rid,batch FROM team_inbox WHERE expires<=?');
  const disabled=stmt('SELECT rid,batch FROM team_inbox WHERE device=?');
  const leases=stmt('SELECT batch FROM team_batches WHERE outcome IS NULL AND deadline<=?');
  const cleanHistory=stmt('DELETE FROM team_decisions WHERE at<=?');
  const cleanBatches=stmt('DELETE FROM team_batches WHERE finished<=?');
  function once(result){
    if(result.changes!==1)throw Error('inbox transaction invariant');
  }
  function retire(rid,status,time){
    once(remove.run(rid));
    once(decision.run(rid,status,time));
  }
  function invalidate(rows,status,time){
    // Expiration/revocation cancels the entire reservation before removal.
    // Other participants return to their original pending/held states.
    for(const batch of new Set(rows.map(row=>row.batch).filter(Boolean))){
      once(close.run('cancel',time,batch));
      unlock.run(batch);
    }
    for(const {rid} of rows)retire(rid,status,time);
  }
  function prune(time){
    cleanHistory.run(time-INBOX_TTL);
    cleanBatches.run(time-INBOX_TTL);
    invalidate(overdue.all(time),'expired',time);
    for(const {batch} of leases.all(time)){
      once(close.run('cancel',time,batch));
      unlock.run(batch);
    }
  }
  function propose({id,rid,seq,box},time){
    if(!validId(rid)||!integer(seq)||seq===0)return error('invalid');
    if(current.get(id)?.seq!==seq)return error('conflict');
    const issue=boxError(box,PROPOSAL_BYTES);
    if(issue)return error(issue);
    if(Buffer.byteLength(box,'base64')<=28)return error('invalid');
    const old=find.get(rid);
    if(old)return old.device===id&&old.seq===seq&&matches.get(rid,box)?{ok:true}:error('conflict');
    if(decided.get(rid))return error('conflict');
    const counts=stmt('SELECT count(*) AS total,count(*) FILTER (WHERE device=?) AS own FROM team_inbox').get(id);
    if(counts.total>=INBOX_MAX||counts.own>=DEVICE_MAX)return error('limit');
    once(stmt('INSERT INTO team_inbox(rid,device,seq,box,created,expires) VALUES(?,?,?,?,?,?)')
      .run(rid,id,seq,box,time,time+INBOX_TTL));
    return {ok:true};
  }
  function review({action,rids,states},time){
    if(!['hold','reject','reserve'].includes(action)||!Array.isArray(rids)||rids.length===0)
      return error('invalid');
    if(rids.length>INBOX_MAX)return error('limit');
    if(!rids.every(validId)||new Set(rids).size!==rids.length)return error('invalid');
    if(states!==undefined&&(!Array.isArray(states)||states.length!==rids.length))return error('invalid');
    for(const [i,rid] of rids.entries()){
      const row=find.get(rid);
      if(states&&row&&states[i]!== (row.held?'held':'pending'))return error('conflict');
      if(!row||row.batch||!current.get(row.device)||(action==='hold'&&row.held))return error('conflict');
    }
    if(action==='reserve'){
      const batch=randomBytes(16).toString('hex');
      once(stmt('INSERT INTO team_batches(batch,size,deadline) VALUES(?,?,?)').run(batch,rids.length,time+LEASE));
      for(const rid of rids)once(reserve.run(batch,rid));
      return {ok:true,batch};
    }
    for(const rid of rids){
      if(action==='hold')once(hold.run(rid));
      else retire(rid,'rejected',time);
    }
    return {ok:true};
  }
  function finish({action,batch},time){
    if(!validId(batch)||!['approve','release','check'].includes(action))return error('invalid');
    const lease=stmt('SELECT size,outcome,deadline FROM team_batches WHERE batch=?').get(batch);
    if(!lease)return error('conflict');
    if(lease.outcome)return lease.outcome===action?{ok:true}:error('conflict');
    const rows=stmt('SELECT rid,device FROM team_inbox WHERE batch=?').all(batch);
    if(lease.deadline<=time||rows.length!==lease.size||rows.some(row=>!current.get(row.device)))
      return error('conflict');
    if(action==='check')return {ok:true};
    once(close.run(action,time,batch));
    if(action==='release')unlock.run(batch);
    else for(const {rid} of rows)retire(rid,'approved',time);
    return {ok:true};
  }
  return {prune,propose,review,finish,
    revoke:(id,time)=>invalidate(disabled.all(id),'revoked',time),
    list:()=>({ok:true,items:pending.all().map(row=>({...row})),history:history.all().map(row=>({...row}))})};
}

export function createService({database,now=Date.now}){
  const db=open(database);
  const inbox=createInbox(db);
  const stmt=sql=>db.prepare(sql);
  const state=stmt('SELECT version,tag FROM team_state WHERE singleton=1');
  const actor=stmt(`SELECT t.role,t.device,d.state FROM team_tokens t
     LEFT JOIN team_devices d ON d.id=t.device WHERE t.digest=?`);
  const issue=stmt('INSERT INTO team_tokens(digest,role,device) VALUES(?,?,?)');
  const lookup=stmt('SELECT state,seq FROM team_devices WHERE id=?');
  const list=stmt(`SELECT id,label,state,expires,seq FROM team_devices
     WHERE state IN ('pending','active') ORDER BY id`);
  const expire=stmt(`UPDATE team_devices SET state='revoked',expires=0,label='',seq=0,box=NULL
     WHERE state='pending' AND expires<=?`);
  const advance=stmt('UPDATE team_state SET version=version+1 WHERE singleton=1');
  const send=stmt('UPDATE team_devices SET seq=?,box=? WHERE id=?');
  const revoke=stmt("UPDATE team_devices SET state='revoked',expires=0,label='',seq=0,box=NULL WHERE id=?");
  const validateRole=(key,role)=>{
    const who=actor.get(hash(key));
    if(!who || who.role!==role)return null;
    if(role==='device' && who.state!=='active')return null;
    if(role==='invite' && who.state!=='pending')return null;
    return who;
  };

  function processRequest(b,op){
    const time=now();
    if(!integer(time)||!integer(time+INBOX_TTL))return error('internal');
    // Prune expired pending records before checking the owner's compare-and-swap.
    // A previous publish plan which included them must be recomputed.
    if(expire.run(time).changes)advance.run();
    const [role,keys]=op;
    const who=validateRole(b.token,role);
    if(!who)return error('denied');
    inbox.prune(time);
    if(!exact(b,['op','token',...keys,...(b.op==='review'&&Object.hasOwn(b,'states')?['states']:[])]))return error('invalid');
    if(keys.includes('id')&&!validId(b.id))return error('invalid');
    if(role!=='owner' && who.device!==b.id)return error('denied');
    const {version,tag}=state.get();
    if(keys.includes('expected')){
      if(!integer(b.expected))return error('invalid');
      if(version!==b.expected)return error('conflict');
    }
    switch(b.op){
      case 'propose':return inbox.propose(b,time);
      case 'inbox':return inbox.list();
      case 'review':return inbox.review(b,time);
      case 'finish':return inbox.finish(b,time);
      case 'list':
        return {ok:true,version,tag,devices:list.all().map(({id,label,state,expires,seq})=>
          ({id,label,active:state==='active',expires,seq}))};
      case 'invite':{
        const label=cleanLabel(b.label);
        if(!label||!validToken(b.invite))return error('invalid');
        const digest=hash(b.invite);
        if(lookup.get(b.id)||actor.get(digest))return error('conflict');
        if(list.all().length>=MAX_DEVICES)return error('limit');
        stmt("INSERT INTO team_devices VALUES(?,?,'pending',?,0,NULL)").run(b.id,label,time+TTL);
        issue.run(digest,'invite',b.id);
        break;
      }
      case 'revoke':{
        const d=lookup.get(b.id);
        if(!d || d.state==='revoked')return error('denied');
        inbox.revoke(b.id,time);
        revoke.run(b.id);
        break;
      }
      case 'publish':{
        if(!validToken(b.tag)||!Array.isArray(b.items))return error('invalid');
        if(b.items.length>MAX_DEVICES)return error('limit');
        const ids=new Set(list.all().map(d=>d.id));
        if(ids.size!==b.items.length)return error('invalid');
        for(const item of b.items){
          if(!exact(item,['id','box'])||!validId(item.id)||!ids.delete(item.id))return error('invalid');
          const issue=boxError(item.box);
          if(issue)return error(issue);
        }
        if(ids.size)return error('invalid');
        // No writes until the entire set of recipients has passed validation.
        for(const {id,box} of b.items)send.run(version+1,box,id);
        stmt('UPDATE team_state SET tag=? WHERE singleton=1').run(b.tag);
        break;
      }
      case 'redeem':{
        if(!validToken(b.newToken))return error('invalid');
        if(!lookup.get(b.id).seq)return error('pending');
        const digest=hash(b.newToken);
        if(actor.get(digest))return error('conflict');
        issue.run(digest,'device',b.id);
        stmt("UPDATE team_devices SET state='active',expires=0 WHERE id=?").run(b.id);
        break;
      }
      case 'read':{
        if(!integer(b.known))return error('invalid');
        const {seq}=lookup.get(b.id);
        if(!seq)return error('pending');
        const info={ok:true,id:b.id,seq,tag};
        if(seq===b.known)return {...info,unchanged:true};
        return {...info,box:stmt('SELECT box FROM team_devices WHERE id=?').get(b.id).box};
      }
      default:return error('invalid');
    }
    advance.run();
    return {ok:true,version:version+1};
  }

  let closed=false;
  const cleanup=setInterval(()=>{
    if(closed)return;
    transaction(db,()=>{
      const time=now();
      if(integer(time))inbox.prune(time);
    });
  },60000);
  cleanup.unref?.();
  return {
    dispatch(body){
      try{
        if(closed)return error('internal');
        if(!record(body)||!operations.has(body.op))return error('invalid');
        if(!validToken(body.token))return error('denied');
        return transaction(db,()=>processRequest(body,operations.get(body.op)));
      }catch{return error('internal')}
    },
    close(){if(!closed){clearInterval(cleanup);db.close();closed=true}}
  };
}

// Restrict browser calls to a precise origin. With an allowlist, include the
// public API origin itself. Never trust client-supplied X-Forwarded-* headers.
function permitted(origin,req,allow){
  if(!origin||origin==='null')return false;
  try{
    const url=new URL(origin);
    if(url.origin!==origin || !['http:','https:'].includes(url.protocol))return false;
    if(allow.size)return allow.has(origin);
    const proto=req.socket.encrypted?'https:':'http:';
    return url.protocol===proto && url.host===req.headers.host;
  }catch{return false}
}

export function createHandler(service,{origins=[]}={}){
  const allow=new Set(origins);
  return async function handle(req,res){
    const send=(status,result)=>{
      res.statusCode=status;
      if(result===undefined)return res.end();
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.end(JSON.stringify(result));
    };
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Vary','Origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    try{
      if(req.url!=='/api/team')return send(404,error('invalid'));
      const origin=req.headers.origin;
      if(!permitted(origin,req,allow))return send(403,error('denied'));
      res.setHeader('Access-Control-Allow-Origin',origin);
      if(req.method==='OPTIONS'){
        const names=(req.headers['access-control-request-headers']||'').toLowerCase().split(',').map(s=>s.trim());
        if(req.headers['access-control-request-method']!=='POST'||names.some(x=>x&&x!=='content-type'))
          return send(403,error('denied'));
        res.setHeader('Access-Control-Allow-Methods','POST');
        res.setHeader('Access-Control-Allow-Headers','Content-Type');
        return send(204);
      }
      if(req.method!=='POST')return send(405,error('invalid'));
      if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'') ||
         !['identity',undefined].includes(req.headers['content-encoding']))return send(415,error('invalid'));
      if(Number(req.headers['content-length'])>BODY_BYTES)return send(413,error('limit'));
      const chunks=[];
      let length=0;
      for await(const chunk of req.iterator({destroyOnReturn:false})){
        length+=chunk.length;
        if(length>BODY_BYTES){req.resume();return send(413,error('limit'))}
        chunks.push(chunk);
      }
      let data;
      try{
        data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length)));
      }catch{return send(400,error('invalid'))}
      return send(200,service.dispatch(data));
    }catch{
      if(!res.headersSent&&!res.destroyed)return send(500,error('internal'));
    }
  };
}
