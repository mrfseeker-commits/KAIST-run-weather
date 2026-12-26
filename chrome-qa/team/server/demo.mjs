// Loopback-only rehearsal. Two random ports isolate browser storage.
// No production account, endpoint, cookies or OAuth provider is used.
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {resolve,join,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createService,initOwner,createHandler} from './service.mjs';
import {createCafe} from './cafe.mjs';
import {randomHex} from '../yeomyeong/team-codec.mjs';
import {ownerCredential} from '../yeomyeong/team-client.mjs';
const publicDir=fileURLToPath(new URL('../yeomyeong/',import.meta.url));
const common='inbox-codec.mjs app.css team.css icon.svg icon192.png icon512.png sunrise.svg album.mjs core.mjs models.mjs team-transport.mjs team-codec.mjs device-store.mjs';
const allowed={
  owner:new Set((common+' inbox-owner.mjs inbox-plan.mjs team-client.mjs demo-owner.mjs demo-owner.html owner-ui.mjs sync.mjs vault.mjs drive.mjs recovery.mjs merge.mjs preview.mjs pack.mjs gate.mjs cafe-auth.mjs').split(' ')),
  staff:new Set((common+' inbox-staff.mjs demo-staff.mjs demo-staff.html staff-session.mjs cafe-demo.mjs').split(' '))
};
const mimes={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
async function data(req){
  const chunks=[];let n=0;
  for await(const part of req){n+=part.length;if(n>5200000)throw Error();chunks.push(part)}
  return JSON.parse(Buffer.concat(chunks).toString());
}
const local=(res,body,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body))};
export async function startDemo(){
  const folder=mkdtempSync(join(tmpdir(),'ym-team-demo-')),database=join(folder,'team.sqlite');
  const ownerFile=join(folder,'Demo_Owner.json');
  const text=JSON.stringify({type:'ym-owner-v1',secret:randomHex()});
  const {token}=await ownerCredential(text);
  if(!initOwner(database,token).ok)throw Error('초기화 실패');
  writeFileSync(ownerFile,text,{mode:0o600,flag:'wx'});
  const service=createService({database});
  const auth=randomHex(),pair='YM1.'+auth+'.'+randomHex();
  let blob='',rev='',writes=0,posts=0;
  const user='연습 운영진';
  async function relay(op,f){
    if(op==='begin'){
      const state=randomHex();
      return {ok:true,state,proof:randomHex(),url:'https://nid.naver.com/oauth2.0/authorize?state='+state};
    }
    if(op==='login'&&f.code==='SIMULATION')return {ok:true,user,session:randomHex(),expires:Date.now()+1200000};
    if(op==='logout')return {ok:true};
    if(op==='prepare')return {ok:true,ticket:randomHex(),user,maxPhotos:5,board:17};
    if(op==='publish')return {ok:true,articleId:++posts};
    return {ok:false};
  }
  const servers=[];
  async function run(role){
    let origin,team,cafe;
    async function route(req,res){
      res.setHeader('Cache-Control','no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Frame-Options','DENY');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      if(!origin||'http://'+req.headers.host!==origin)return local(res,{},403);
      if(req.url==='/api/team')return team(req,res);
      if(req.url==='/api/cafe'&&role==='staff')return cafe(req,res);
      if(req.method==='POST'&&role==='owner'&&req.headers.origin===origin){
        if(req.url==='/api/demo-init'){
          if((await data(req)).token!==token)return local(res,{},403);
          return local(res,{pair});
        }
        if(req.url==='/api/personal-drive'){
          const b=await data(req);
          if(b.auth!==auth)return local(res,{ok:false,error:'auth'});
          if(b.action==='read')return local(res,b.known&&b.known===rev?{ok:true,rev,unchanged:true}:{ok:true,rev,data:blob});
          if(b.action==='write'&&typeof b.data==='string'&&b.data.startsWith('YMDB1.')){
            if(b.expected!==rev)return local(res,{ok:false,error:'conflict'});
            blob=b.data;rev='r'+(++writes);return local(res,{ok:true,rev});
          }
        }
      }
      if(req.method!=='GET')return local(res,{},405);
      const path=req.url.split('?')[0];
      if(path==='/weather_data.json'||path==='/training_schedule.json')return local(res,{});
      const file=path==='/'?'demo-'+role+'.html':path.slice(1);
      if(!allowed[role].has(file))return local(res,{},404);
      const bytes=readFileSync(join(publicDir,file));
      res.writeHead(200,{'Content-Type':mimes[extname(file)]});res.end(bytes);
    }
    const server=createServer((req,res)=>route(req,res).catch(()=>{if(!res.headersSent)local(res,{},400);else res.end()}));
    server.listen(0,'127.0.0.1');servers.push(server);await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
    const ops=role==='owner'?['list','invite','publish','revoke','inbox','review','finish']:['read','redeem','propose'];
    team=createHandler({dispatch:q=>ops.includes(q?.op)?service.dispatch(q):{ok:false,code:'denied'}},{origins:[origin]});cafe=createCafe(service,{origin,relay});
    return origin+'/';
  }
  const owner=await run('owner'),staff=await run('staff');
  const stats=()=>({writes,posts});
  function close(){
    for(const server of servers){server.close();server.closeAllConnections()}
    service.close();rmSync(folder,{recursive:true,force:true});
  }
  return {owner,staff,ownerFile,stats,close};
}
if(resolve(process.argv[1]||'')===fileURLToPath(import.meta.url)){
  const preview=await startDemo();
  console.log('연습용 최고관리자 화면  '+preview.owner+'\n관리자 인증 파일  '+preview.ownerFile+'\n운영진 화면  '+preview.staff);
  console.log('가상 회원만 사용하세요. 종료하려면 Ctrl+C를 누르세요.');
  for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>{preview.close();process.exit(0)});
}
