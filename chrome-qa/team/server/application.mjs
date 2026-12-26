// Application handler factory for two independent origins. No listener, outbound
// request, production credential, account or implicit fallback is configured.
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {extname} from 'node:path';
import {createService,createHandler,initOwner} from './service.mjs';
import {createCafe} from './cafe.mjs';
import {randomHex} from '../yeomyeong/team-codec.mjs';
import {ownerCredential} from '../yeomyeong/team-client.mjs';
const common='inbox-codec.mjs icon.svg icon192.png icon512.png sunrise.svg app.css team.css team-transport.mjs team-codec.mjs device-store.mjs album.mjs core.mjs models.mjs naver.html naver.mjs ort.wasm.bundle.min.mjs ort-wasm-simd-threaded.mjs';
const files={
  owner:new Set((common+' inbox-owner.mjs inbox-plan.mjs team-client.mjs owner.html owner-app.mjs owner-ui.mjs owner-cafe.mjs drive.mjs merge.mjs pack.mjs recovery.mjs sync.mjs vault.mjs preview.mjs gate.mjs').split(' ')),
  staff:new Set((common+' inbox-staff.mjs staff.html staff.mjs staff-session.mjs cafe-auth.mjs').split(' '))
};
const types={'.mjs':'text/javascript; charset=utf-8','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
export async function provision(database,output){
  // Only a server administrator with local filesystem access can provision.
  // There is no HTTP bootstrap, self-registration, or owner promotion.
  const text=JSON.stringify({type:'ym-owner-v1',secret:randomHex()});
  const {token}=await ownerCredential(text);
  writeFileSync(output,text,{flag:'wx',mode:0o600});
  const result=initOwner(database,token);
  if(!result.ok){unlinkSync(output);throw Error('서버 초기화 실패 또는 기존 최고관리자가 있습니다.')}
}
export function createApplication({database,ownerOrigin,staffOrigin,relay,personalDrive,ownerCafe,feed}){
  if(ownerOrigin===staffOrigin||![ownerOrigin,staffOrigin].every(x=>new URL(x).protocol==='https:'&&new URL(x).origin===x))
    throw Error('최고관리자와 운영진의 HTTPS 출처를 분리하세요.');
  const service=createService({database});
  const cafe=createCafe(service,{origin:staffOrigin,relay});
  function create(role,origin,ops){
    const team=createHandler({dispatch:x=>ops.has(x?.op)?service.dispatch(x):{ok:false,code:'denied'}},{origins:[origin]});
    return async function handle(req,res){
      const refuse=(code=403)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end('{"ok":false,"code":"denied"}')};
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Frame-Options','DENY');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Strict-Transport-Security','max-age=31536000');
      try{
        if(req.headers.host!==new URL(origin).host)return refuse();
        if(req.url==='/api/team')return await team(req,res);
        if(req.method==='POST'){
          if(req.headers.origin!==origin)return refuse();
          if(role==='staff'&&req.url==='/api/cafe')return await cafe(req,res);
          // The personal and owner-cafe adapters retain their separate upstream
          // authentication requirements and are never installed on staff hosts.
          if(role==='owner'&&req.url==='/api/personal-drive'&&personalDrive)return await personalDrive(req,res);
          if(role==='owner'&&req.url==='/api/owner-cafe'&&ownerCafe)return await ownerCafe(req,res);
          return refuse();
        }
        if(req.method!=='GET')return refuse(405);
        const path=req.url.split('?')[0];
        if(path==='/training_schedule.json'||path==='/weather_data.json'){
          res.writeHead(200,{'Content-Type':'application/json'});
          return res.end(JSON.stringify(feed?await feed(path):{}));
        }
        const name=path==='/'?role+'.html':path.slice(1);
        if(!files[role].has(name))return refuse(404);
        const source=readFileSync(new URL('../yeomyeong/'+name,import.meta.url));
        res.writeHead(200,{'Content-Type':types[extname(name)]});res.end(source);
      }catch{if(!res.headersSent)refuse(503);else res.end()}
    };
  }
  return {
    owner:create('owner',ownerOrigin,new Set(['list','invite','publish','revoke','inbox','review','finish'])),
    staff:create('staff',staffOrigin,new Set(['redeem','read','propose'])),
    close:()=>service.close()
  };
}
