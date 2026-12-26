// Temporary two-origin HTTPS harness for the preview's real application handlers.
// No real account, private file, external adapter, or production endpoint.
import {createServer} from 'node:https';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {provision,createApplication} from './team/server/application.mjs';
import {randomHex} from './team/yeomyeong/team-codec.mjs';
const asset=name=>fileURLToPath(new URL('./fixtures/'+name,import.meta.url));
export async function startLab(){
  const folder=mkdtempSync(join(tmpdir(),'yeomyeong-ci-'));
  const ownerFile=join(folder,'Owner.json'),database=join(folder,'team.sqlite');
  const servers=[],origins={};
  let dropReceipt=false,drops=0;
  let app,rev='',blob='',writes=0,posts=0,reads=0,seed=true;
  const auth=randomHex();
  const close=()=>{
    for(const server of servers){server.close();server.closeAllConnections()}
    app?.close();rmSync(folder,{recursive:true,force:true});
  };
  async function personalDrive(req,res){
    const data=[];
    for await(const part of req)data.push(part);
    const b=JSON.parse(Buffer.concat(data).toString());
    res.setHeader('Content-Type','application/json');
    const reply=body=>res.end(JSON.stringify(body));
    if(b.auth!==auth)return reply({ok:false,error:'auth'});
    if(b.action==='read'){
      reads++;
      return reply(b.known&&b.known===rev?{ok:true,rev,unchanged:true}:{ok:true,rev,data:blob});
    }
    if(b.action==='write'&&typeof b.data==='string'&&b.data.startsWith('YMDB1.')){
      if(b.expected!==rev)return reply({ok:false,error:'conflict'});
      blob=b.data;rev='r'+(++writes);
      // Simulate a commit whose successful response body was lost.
      if(dropReceipt){dropReceipt=false;drops++;return res.end('')}
      return reply({ok:true,rev});
    }
    return reply({ok:false,error:'data'});
  }
  try{
    await provision(database,ownerFile);
    const key=join(folder,'key.pem'),cert=join(folder,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1',
      '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
    const tls={key:readFileSync(key),cert:readFileSync(cert)};
    for(const role of ['owner','staff']){
      const server=createServer(tls,(req,res)=>{
        if(!app||'https://'+req.headers.host!==origins[role]){res.writeHead(403);return res.end()}
        if(seed&&role==='owner'&&req.method==='GET'){
          const send=(type,data)=>{res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});res.end(data)};
          if(req.url==='/seed.html')return send('text/html; charset=utf-8','<!doctype html><p id="result">new</p><script type="module" src="/seed.mjs"></script>');
          if(req.url==='/seed.mjs')return send('text/javascript',readFileSync(new URL('./seed.mjs',import.meta.url)));
          if(req.url==='/seed-models')return send('application/octet-stream',readFileSync(asset('models.bin')));
          if(req.url==='/seed-link'){
            seed=false;
            return send('text/plain','YM1.'+auth+'.'+randomHex());
          }
        }
        if(req.url==='/api/cafe'||req.url==='/api/owner-cafe')posts++;
        return app[role](req,res);
      });
      servers.push(server);server.listen(0,'127.0.0.1');await once(server,'listening');
      origins[role]='https://127.0.0.1:'+server.address().port;
    }
    app=createApplication({database,ownerOrigin:origins.owner,staffOrigin:origins.staff,personalDrive});
    return {owner:origins.owner+'/',staff:origins.staff+'/',ownerFile,models:asset('models.bin'),
      photoA:asset('a.jpg'),photoB:asset('b.jpg'),photoC:asset('c.jpg'),photoD:asset('d.jpg'),photoE:asset('e.png'),
      loseNextWriteReply(){dropReceipt=true},stats:()=>({reads,writes,posts,drops}),close};
  }catch(e){close();throw e}
}
