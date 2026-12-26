// Public UI. Each role is pinned to a separate browser origin. Authority
// always comes from a credential, never from an Origin or a device label.
const ownerOrigin='https://mrfseeker-commits.github.io';
const staffOrigin='https://staff-placeholder.example';
const ownerOps=new Set(['list','invite','publish','revoke','inbox','review','finish']);
const staffOps=new Set(['redeem','read','propose']);
const common={
  'Cache-Control':'no-store, max-age=0','X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
  'X-Robots-Tag':'noindex, nofollow, noarchive',
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy':"frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'"
};
function json(status,value,extra={}){
  return new Response(value===null?null:JSON.stringify(value),{status,headers:{
    ...common,'Content-Type':'application/json; charset=utf-8',Vary:'Origin',...extra}});
}
async function limited(request,cap){
  if(!request.body)throw Error('empty');
  if(Number(request.headers.get('Content-Length'))>cap)throw RangeError();
  const reader=request.body.getReader();
  const dec=new TextDecoder('utf-8',{fatal:true});
  let count=0,out='';
  for(;;){
    const r=await reader.read();
    if(r.done)break;
    if((count+=r.value.byteLength)>cap){void reader.cancel().catch(()=>{});throw RangeError()}
    out+=dec.decode(r.value,{stream:true});
  }
  return JSON.parse(out+dec.decode());
}
async function api(request,url,env,ctx){
  const origin=request.headers.get('Origin'),team=url.pathname==='/api/team',owner=origin===ownerOrigin;
  const valid=origin===staffOrigin||owner&&team;
  if(!valid||url.search)return json(403,{ok:false,code:'denied'});
  const cors={'Access-Control-Allow-Origin':origin};
  const fail=(status,code)=>json(status,{ok:false,code},cors);
  const send=value=>json(200,value,cors);
  if(request.method==='OPTIONS'){
    if(request.headers.get('Access-Control-Request-Method')!=='POST'||
       (request.headers.get('Access-Control-Request-Headers')||'').split(',').some(s=>s.trim()&&s.trim().toLowerCase()!=='content-type'))return fail(403,'denied');
    return json(204,null,{...cors,'Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST','Access-Control-Max-Age':'300'});
  }
  if(request.method!=='POST')return fail(405,'invalid');
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type')||'')||
    ![null,'identity'].includes(request.headers.get('Content-Encoding')))return fail(415,'invalid');
  let data;
  try{data=await limited(request,team?(owner?12*1024**2+65536:103000):36_000_000)}
  catch(e){return e instanceof RangeError?fail(413,'limit'):fail(400,'invalid')}
  try{
    const db=env.DB;
    if(!db||!/^[a-f0-9]{64}$/.test(ownerDigest))return fail(503,'internal');
    if(team){
      if(!(owner?ownerOps:staffOps).has(data?.op))return fail(403,'denied');
      const result=await dispatch(db,ownerDigest,data);
      if(result.ok&&(data.op==='revoke'||data.op==='inbox'||data.op==='list')){
        ctx.waitUntil(cleanupCafe(db).catch(()=>{}));
      }
      return send(result);
    }
    const permitted=async p=>{
      const r=await dispatch(db,ownerDigest,{op:'read',id:p.id,token:p.token,known:p.seq});
      return r.ok===true&&r.unchanged===true&&r.seq===p.seq&&r.id===p.id;
    };
    return send(await cafe(db,data,permitted));
  }catch{
    if(!team&&data?.action==='publish')return send({ok:false,uncertain:true,error:'등록 여부를 카페에서 먼저 확인해 주세요.'});
    return fail(503,'internal');
  }
}
async function schedule(path){
  // Anonymous, fixed public resources. Do not forward browser headers.
  try{
    const r=await fetch('https://mrfseeker-commits.github.io/run'+path,{redirect:'error',signal:AbortSignal.timeout(5500)});
    if(!r.ok||!r.body)throw Error();
    const pic=path.endsWith('.webp');
    if(pic&&!/^image\/webp/i.test(r.headers.get('Content-Type')||''))throw Error();
    return new Response(r.body,{headers:{...common,'Content-Type':pic?'image/webp':'application/json; charset=utf-8'}});
  }catch{return json(502,{ok:false})}
}
const mime={'mjs':'text/javascript; charset=utf-8','html':'text/html; charset=utf-8','css':'text/css; charset=utf-8','svg':'image/svg+xml','png':'image/png'};
export default {
  async fetch(request,env,ctx){
    const url=new URL(request.url),p=url.pathname;
    if(url.origin!==staffOrigin)return json(403,{ok:false,code:'denied'});
    if(p==='/api/team'||p==='/api/cafe')return api(request,url,env,ctx);
    if(!['GET','HEAD'].includes(request.method))return json(405,{ok:false});
    if(p==='/health'){
      try{
        await env.DB.prepare('SELECT 1 FROM ym_team,ym_cipher,ym_used,ym_decision,ym_cafe_start,ym_cafe_session,ym_cafe_ticket WHERE 0').first();
        return json(200,{ok:true,release:'ym-team-1'});
      }catch{return json(503,{ok:false})}
    }
    if(p==='/training_schedule.json'||p==='/weather_data.json'||/^\/assets\/training\/current\/[a-z]+\.webp$/.test(p))return schedule(p);
    const name=p==='/'||p==='/index.html'?'staff.html':p.slice(1);
    if(!Object.hasOwn(assets,name))return json(404,{ok:false});
    const ext=name.split('.').pop();
    const payload=request.method==='HEAD'?null:ext==='png'?Uint8Array.from(atob(assets[name]),c=>c.charCodeAt(0)):assets[name];
    return new Response(payload,{headers:{...common,'Content-Type':mime[ext]}});
  }
};
