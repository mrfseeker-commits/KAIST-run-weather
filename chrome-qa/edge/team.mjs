// Cloudflare D1. Only the trusted Worker supplies the SHA-256 hex digest of
// the owner's auth token. No bootstrap route, raw tokens, or decryption keys.
// All mutable data belongs to the database; isolates may be replaced at any time.
const RETENTION = 30 * 86400000;
const INVITE_TTL = 15 * 60000;
const LEASE_TTL = 120000;
const MAX_DEVICES = 20;
const MAX_QUEUE = 200;
const MAX_PER_DEVICE = 25;
const MAX_BOX = 3 * 1024 * 1024;
const MAX_PUBLISH = 12 * 1024 * 1024;
const CHUNK = 512 * 1024;

const error = code => ({ok:false,code});
const tokenOK = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const idOK = x => typeof x === 'string' && /^[0-9a-f]{32}$/.test(x);
const integer = n => Number.isSafeInteger(n) && n >= 0;
const record = o => !!o && typeof o === 'object' && !Array.isArray(o);
const exact = (o,keys) => record(o) && Object.keys(o).length === keys.length &&
  keys.every(k=>Object.hasOwn(o,k));
const hex = bytes => Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
const digest = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
const randomId = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const byId = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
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
  if(typeof value !== 'string' || value.length > 256 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))return '';
  const label=value.normalize('NFC').trim().replace(/\s+/gu,' ');
  return [...label].length<=48 ? label : '';
}
function boxError(s,max=MAX_BOX){
  if(typeof s!=='string')return 'invalid';
  if(s.length>4*Math.ceil(max/3))return 'limit';
  if(s.length%4 || s.length<40 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s))return 'invalid';
  // Only decode the last quartet to check padding bits. All sizes count the
  // IV and authentication tag; proposals must also contain non-empty data.
  const tail=s.slice(-4), decoded=atob(tail);
  if(btoa(decoded)!==tail)return 'invalid';
  const size=(s.length/4-1)*3+decoded.length;
  if(size<28||(max!==MAX_BOX&&size===28))return 'invalid';
  if(size>max)return 'limit';
  return null;
}

const EMPTY = () => ({version:0,tag:'',devices:[],queue:[],leases:[],sweep:0});
const guard = 'EXISTS (SELECT 1 FROM ym_team WHERE singleton=1 AND revision=?)';
const head = 'SELECT revision,metadata FROM ym_team WHERE singleton=1';

// A single small metadata record contains only current devices, pending rows
// and active leases. Ciphertexts, used identifiers and outcomes are separate.
// Each batch first tries a revision CAS. Every *other* mutation must see the
// fresh random revision inside that same serializable batch. A failed CAS
// therefore executes zero writes, including deletes, and can be retried.
async function attempt(db,ownerDigest,b,auth,now){
  const [role,keys]=operations.get(b.op);
  const row=await db.prepare(head).first();
  const s=row ? JSON.parse(row.metadata) : EMPTY();
  const original=row?.metadata ?? JSON.stringify(s);
  const revision=randomId();
  const writes=[];
  const change=(sql,...args)=>writes.push(db.prepare(sql).bind(...args,revision));
  let dependentRead=false;
  const first=(sql,...args)=>{
    dependentRead=true;
    return db.prepare(sql).bind(...args).first();
  };
  const all=async(sql,...args)=>{
    dependentRead=true;
    return (await db.prepare(sql).bind(...args).all()).results;
  };
  const removeBoxes=(kind,ids)=>{
    if(ids.length)change(`DELETE FROM ym_cipher WHERE kind=? AND id IN (SELECT value FROM json_each(?)) AND ${guard}`,
      kind,JSON.stringify(ids));
  };
  const saveBox=(kind,id,box)=>{
    for(let offset=0;offset<box.length;offset+=CHUNK)
      change(`INSERT INTO ym_cipher(kind,id,part,payload) SELECT ?,?,?,? WHERE ${guard}`,
        kind,id,offset/CHUNK,box.slice(offset,offset+CHUNK));
  };
  const used=(id,hash)=>first('SELECT 1 FROM ym_used WHERE identifier IN (?,?)',id,hash);
  const mark=value=>change(`INSERT INTO ym_used(identifier) SELECT ? WHERE ${guard}`,value);
  const prior=(kind,id)=>first('SELECT outcome FROM ym_decision WHERE kind=? AND id=? AND at>?',kind,id,now-RETENTION);
  function log(kind,ids,outcome){
    if(!ids.length)return;
    change(`INSERT INTO ym_decision(kind,id,outcome,at)
      SELECT ?,value,?,? FROM json_each(?) WHERE ${guard}`,kind,outcome,now,JSON.stringify(ids));
    if(!s.sweep||s.sweep>now+RETENTION)s.sweep=now+RETENTION;
  }
  function closeLeases(ids,outcome){
    if(!ids.size)return;
    for(const q of s.queue)if(ids.has(q.batch))q.batch=null;
    s.leases=s.leases.filter(l=>!ids.has(l.batch));
    log('lease',[...ids],outcome);
  }
  function retire(ids,outcome){
    const set=new Set(ids);
    s.queue=s.queue.filter(q=>!set.has(q.rid));
    removeBoxes('proposal',ids);
    log('request',ids,outcome);
  }
  function invalidate(rows,outcome){
    closeLeases(new Set(rows.map(q=>q.batch).filter(Boolean)),'cancel');
    retire(rows.map(q=>q.rid),outcome);
  }
  async function prune(){
    if(s.sweep&&s.sweep<=now){
      const cutoff=now-RETENTION;
      change(`DELETE FROM ym_decision WHERE at<=? AND ${guard}`,cutoff);
      const next=await first('SELECT MIN(at) AS stamp FROM ym_decision WHERE at>?',cutoff);
      s.sweep=next.stamp==null ? 0 : next.stamp+RETENTION;
    }
    invalidate(s.queue.filter(q=>q.expires<=now),'expired');
    closeLeases(new Set(s.leases.filter(l=>l.deadline<=now).map(l=>l.batch)),'cancel');
  }

  async function propose(device){
    if(!idOK(b.rid)||!integer(b.seq)||!b.seq)return error('invalid');
    if(device.seq!==b.seq)return error('conflict');
    const issue=boxError(b.box,75000);
    if(issue)return error(issue);
    const old=s.queue.find(q=>q.rid===b.rid);
    if(old){
      if(old.id!==b.id||old.seq!==b.seq)return error('conflict');
      const stored=await first("SELECT payload FROM ym_cipher WHERE kind='proposal' AND id=? AND part=0",b.rid);
      return stored?.payload===b.box ? {ok:true} : error('conflict');
    }
    if(await prior('request',b.rid))return error('conflict');
    if(s.queue.length>=MAX_QUEUE||s.queue.filter(q=>q.id===b.id).length>=MAX_PER_DEVICE)return error('limit');
    s.queue.push({id:b.id,seq:b.seq,rid:b.rid,created:now,expires:now+RETENTION,held:false,batch:null});
    saveBox('proposal',b.rid,b.box);
    return {ok:true};
  }
  async function inbox(){
    // Bound the amount returned per D1 query. Paged reads are verified against
    // the same metadata revision before they may leave the Worker.
    const payloads=new Map();
    for(let i=0;i<s.queue.length;i+=16){
      const rids=s.queue.slice(i,i+16).map(q=>q.rid);
      const page=await all("SELECT id,payload FROM ym_cipher WHERE kind='proposal' AND id IN (SELECT value FROM json_each(?))",JSON.stringify(rids));
      for(const {id,payload} of page)payloads.set(id,payload);
    }
    const items=[];
    for(const {id,seq,rid,created,expires,batch,held} of s.queue){
      const box=payloads.get(rid),device=s.devices.find(d=>d.id===id&&d.active);
      if(!box||!device)return error('internal');
      items.push({id,seq,rid,box,created,expires,label:device.label,status:batch?'reserved':held?'held':'pending'});
    }
    items.sort((a,b)=>a.created-b.created||(a.rid<b.rid?-1:a.rid>b.rid?1:0));
    const recent=await all("SELECT id AS rid,outcome AS status,at FROM ym_decision WHERE kind='request' AND at>? ORDER BY at DESC,rowid DESC LIMIT 100",now-RETENTION);
    const history=[...newlyExpired.reverse().map(rid=>({rid,status:'expired',at:now})),...recent].slice(0,100);
    return {ok:true,items,history};
  }
  function review(){
    const {action,rids,states}=b;
    if(!['hold','reject','reserve'].includes(action)||!Array.isArray(rids)||rids.length===0)return error('invalid');
    if(rids.length>MAX_QUEUE)return error('limit');
    if(!rids.every(idOK)||new Set(rids).size!==rids.length)return error('invalid');
    if(states!==undefined&&(!Array.isArray(states)||states.length!==rids.length))return error('invalid');
    const rows=rids.map(rid=>s.queue.find(q=>q.rid===rid));
    for(const [i,q] of rows.entries()){
      if(!q||q.batch||!s.devices.some(d=>d.id===q.id&&d.active)||(action==='hold'&&q.held))return error('conflict');
      if(states&&states[i]!== (q.held?'held':'pending'))return error('conflict');
    }
    if(action==='reserve'){
      const batch=randomId();
      s.leases.push({batch,size:rids.length,deadline:now+LEASE_TTL});
      for(const q of rows)q.batch=batch;
      return {ok:true,batch};
    }
    if(action==='hold')for(const q of rows)q.held=true;
    else retire(rids,'rejected');
    return {ok:true};
  }
  async function finish(){
    const {batch,action}=b;
    if(!idOK(batch)||!['approve','release','check'].includes(action))return error('invalid');
    const lease=s.leases.find(l=>l.batch===batch);
    // An expired or revoked lease is not reusable. Completed approvals and
    // releases can be retried safely following an ambiguous network result.
    if(!lease)return (await prior('lease',batch))?.outcome===action ? {ok:true} : error('conflict');
    const rows=s.queue.filter(q=>q.batch===batch);
    if(lease.deadline<=now||rows.length!==lease.size||rows.some(q=>!s.devices.some(d=>d.id===q.id&&d.active)))
      return error('conflict');
    if(action==='check')return {ok:true};
    closeLeases(new Set([batch]),action);
    if(action==='approve')retire(rows.map(q=>q.rid),'approved');
    return {ok:true};
  }

  const newlyExpired=s.queue.filter(q=>q.expires<=now).map(q=>q.rid);
  async function process(){
    const expired=s.devices.filter(d=>!d.active&&d.expires<=now);
    if(expired.length){
      removeBoxes('device',expired.map(d=>d.id));
      s.devices=s.devices.filter(d=>d.active||d.expires>now);
      s.version++;
    }
    const device=s.devices.find(d=>d.auth===auth);
    if(role==='owner'?ownerDigest!==auth:(!device||device.active!==(role==='device')||auth===ownerDigest))
      return error('denied');
    await prune();
    if(!exact(b,['op','token',...keys,...(b.op==='review'&&Object.hasOwn(b,'states')?['states']:[])]))return error('invalid');
    if(keys.includes('id')&&!idOK(b.id))return error('invalid');
    if(role!=='owner'&&device.id!==b.id)return error('denied');
    if(keys.includes('expected')){
      if(!integer(b.expected))return error('invalid');
      if(s.version!==b.expected)return error('conflict');
    }
    switch(b.op){
      case 'propose':return propose(device);
      case 'inbox':return inbox();
      case 'review':return review();
      case 'finish':return finish();
      case 'list':return {ok:true,version:s.version,tag:s.tag,devices:s.devices.map(({id,label,active,expires,seq})=>
        ({id,label,active,expires,seq})).sort(byId)};
      case 'invite':{
        const label=cleanLabel(b.label);
        if(!label||!tokenOK(b.invite))return error('invalid');
        const hash=await digest(b.invite);
        if(hash===ownerDigest||await used(b.id,hash))return error('conflict');
        if(s.devices.length>=MAX_DEVICES)return error('limit');
        s.devices.push({id:b.id,label,active:false,expires:now+INVITE_TTL,seq:0,auth:hash});
        mark(b.id);mark(hash);
        break;
      }
      case 'revoke':{
        if(!s.devices.some(d=>d.id===b.id))return error('denied');
        invalidate(s.queue.filter(q=>q.id===b.id),'revoked');
        removeBoxes('device',[b.id]);
        s.devices=s.devices.filter(d=>d.id!==b.id);
        break;
      }
      case 'publish':{
        if(!tokenOK(b.tag)||!Array.isArray(b.items))return error('invalid');
        if(b.items.length>MAX_DEVICES)return error('limit');
        const ids=new Set(s.devices.map(d=>d.id));
        if(ids.size!==b.items.length)return error('invalid');
        let size=0;
        for(const item of b.items){
          if(!exact(item,['id','box'])||!idOK(item.id)||!ids.delete(item.id))return error('invalid');
          const issue=boxError(item.box);
          if(issue)return error(issue);
          size+=item.box.length;
          if(size>MAX_PUBLISH)return error('limit');
        }
        removeBoxes('device',s.devices.map(d=>d.id));
        for(const {id,box} of b.items)saveBox('device',id,box);
        for(const d of s.devices)d.seq=s.version+1;
        s.tag=b.tag;
        break;
      }
      case 'redeem':{
        if(!tokenOK(b.newToken))return error('invalid');
        if(!device.seq)return error('pending');
        const hash=await digest(b.newToken);
        if(hash===ownerDigest||await used(hash,hash))return error('conflict');
        mark(hash);
        device.auth=hash;
        device.active=true;
        device.expires=0;
        break;
      }
      case 'read':{
        if(!integer(b.known))return error('invalid');
        if(!device.seq)return error('pending');
        const info={ok:true,id:b.id,seq:device.seq,tag:s.tag};
        if(device.seq===b.known)return {...info,unchanged:true};
        const parts=await all("SELECT part,payload FROM ym_cipher WHERE kind='device' AND id=? ORDER BY part",b.id);
        if(!parts.length||parts.some((p,i)=>p.part!==i))return error('internal');
        return {...info,box:parts.map(p=>p.payload).join('')};
      }
      default:return error('invalid');
    }
    return {ok:true,version:++s.version};
  }

  const answer=await process();
  const metadata=JSON.stringify(s);
  if(metadata===original&&!writes.length){
    if(dependentRead){
      const check=await db.prepare('SELECT revision FROM ym_team WHERE singleton=1').first();
      if(check?.revision!==row?.revision)return null;
    }
    return answer;
  }
  const cas=row ?
    db.prepare('UPDATE ym_team SET revision=?,metadata=? WHERE singleton=1 AND revision=?').bind(revision,metadata,row.revision) :
    db.prepare('INSERT OR IGNORE INTO ym_team(singleton,revision,metadata) VALUES(1,?,?)').bind(revision,metadata);
  const result=await db.batch([cas,...writes]);
  return result[0].meta.changes===1 ? answer : null;
}

export async function dispatch(db,ownerDigest,body,now=Date.now()){
  try{
    if(!tokenOK(ownerDigest)||!integer(now)||!integer(now+RETENTION))return error('internal');
    if(!record(body)||!operations.has(body.op))return error('invalid');
    if(!tokenOK(body.token))return error('denied');
    const auth=await digest(body.token);
    if(operations.get(body.op)[0]==='owner'&&auth!==ownerDigest)return error('denied');
    for(let tries=0;tries<4;tries++){
      const answer=await attempt(db,ownerDigest,body,auth,now);
      if(answer!==null)return answer;
    }
    return error('conflict');
  }catch{return error('internal')}
}
