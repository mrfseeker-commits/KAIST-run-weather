// Only loopback. Substitute temporary origins + in-memory D1 and a fresh
// verifier into the shipping handler. No live relay or network calls.
import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fakeDB} from './fake-d1.mjs';
import {ownerCredential} from './owner/out/team-client.mjs';
import {dispatch} from './team.mjs';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const blocked=()=>{throw Error('No live relay')};
const local=o=>{if(!/^https:\/\/127\.0\.0\.1:\d+$/.test(o))throw Error('loopback expected');return o};
export async function edgeApplication(original,origins,file){
  const owner=local(origins.owner),staff=local(origins.staff);
  const db=fakeDB();
  const {token}=await ownerCredential(readFileSync(file,'utf8'));
  const digest=createHash('sha256').update(token).digest('hex');
  const source=read('entry.mjs').replaceAll('https://mrfseeker-commits.github.io',owner)
    .replaceAll('https://staff-placeholder.example',staff).replace('export default {','return {');
  const worker=new Function('dispatch','ownerDigest','cafe','cleanupCafe','fetch',source)(dispatch,digest,blocked,async()=>{},blocked);
  return {close(){db.close();original.close()},...Object.fromEntries(['owner','staff'].map(role=>[role,async(req,res)=>{
    const path=req.url.split('?')[0];
    if(path==='/api/team'&&role==='staff'){
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const r=await worker.fetch(new Request(staff+req.url,{method:req.method,headers:req.headers,
        body:req.method==='POST'?Buffer.concat(chunks):undefined}),{DB:db},{waitUntil(){ }});
      res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));return;
    }
    if(path==='/api/team'){res.writeHead(403);res.end();return}
    const f=path==='/'?'owner.html':path.slice(1);
    if(role==='owner'&&req.method==='GET'&&/^[a-z-]+\.(mjs|html|css)$/.test(f)&&existsSync(new URL('owner/out/'+f,import.meta.url))){
      let text=read('owner/out/'+f).replaceAll('https://staff-placeholder.example',staff);
      // The personal adapter stays inside the original test lab.
      if(f==='owner-app.mjs')text=text.replace("'./cafe-auth.mjs'","'./owner-cafe.mjs'");
      res.writeHead(200,{'content-type':({'mjs':'text/javascript','html':'text/html','css':'text/css'})[f.split('.').pop()]+'; charset=utf-8','cache-control':'no-store'});
      res.end(text);return;
    }
    return original[role](req,res);
  }]))};
}
