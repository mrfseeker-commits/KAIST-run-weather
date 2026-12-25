import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,existsSync,readFileSync,rmSync} from 'node:fs';
import {Readable} from 'node:stream';
import {ownerCredential} from '../yeomyeong/team-client.mjs';
import {createApplication,provision} from './application.mjs';
const ownerOrigin='https://admin.test',staffOrigin='https://staff.test';
async function fixture(t){
  const dir=mkdtempSync(resolve(tmpdir(),'ym-staging-')),database=resolve(dir,'db'),file=resolve(dir,'owner');
  await provision(database,file);
  const {token}=await ownerCredential(readFileSync(file,'utf8'));
  const service=createApplication({ownerOrigin,staffOrigin,database});
  t.after(()=>{service.close();rmSync(dir,{force:true,recursive:true})});
  async function http(role,url,body,origin=role==='owner'?ownerOrigin:staffOrigin){
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    Object.assign(req,{method:body?'POST':'GET',url,headers:{'content-type':'application/json',host:new URL(origin).host,origin}});
    const res={statusCode:200,setHeader(){},writeHead(status){this.statusCode=status},end(x){this.body=String(x)}};
    await service[role](req,res);return res;
  }
  return {database,dir,file,http,token};
}
test('최고관리자 등록은 서버에서 한 번만 가능하고 파일 교체 불가',async t=>{
  const {database,file,dir,token,http}=await fixture(t);
  const other=resolve(dir,'other');await assert.rejects(provision(database,other));assert.ok(!existsSync(other));
  await assert.rejects(provision(database,file));assert.equal((await ownerCredential(readFileSync(file,'utf8'))).token,token);
  assert.ok(JSON.parse((await http('owner','/api/team',{op:'list',token})).body).ok);
  for(const op of ['init','grant','promote','bootstrap','register','owner']){
    for(const role of ['owner','staff'])assert.ok(!JSON.parse((await http(role,'/api/team',{op,token})).body).ok);
  }
});
test('운영진 주소에서는 최고관리자 작업과 개인 Drive 경로가 닫힘',async t=>{
  const {database,http,token}=await fixture(t);
  assert.throws(()=>createApplication({database,ownerOrigin,staffOrigin:ownerOrigin}));
  assert.throws(()=>createApplication({database,ownerOrigin,staffOrigin:'http://staff.test'}));
  for(const op of ['list','invite','publish','revoke'])assert.equal(JSON.parse((await http('staff','/api/team',{op,token})).body).code,'denied');
  for(const path of ['/api/personal-drive','/api/owner-cafe','/api/demo-init'])
    assert.equal((await http('staff',path,{token})).statusCode,403);
  for(const path of ['/owner.html','/team-client.mjs','/demo-owner.html','/vault.mjs','/drive.mjs','/owner-ui.mjs','/../owner.html','/demo-staff.html'])
    assert.equal((await http('staff',path)).statusCode,404);
  assert.equal((await http('owner','/api/team',{op:'list',token},staffOrigin)).statusCode,403);
  assert.equal((await http('owner','/api/personal-drive',{token})).statusCode,403);
});
test('각 역할의 앱과 모듈은 별도 출처의 허용된 파일로 한정',async t=>{
  const {http}=await fixture(t);
  for(const role of ['owner','staff']){
    const root=await http(role,'/');assert.equal(root.statusCode,200);
    const seen=new Set();
    async function visit(path){
      if(seen.has(path))return;
      seen.add(path);
      const res=await http(role,'/'+path);assert.equal(res.statusCode,200,path);
      assert.doesNotMatch(res.body,/script\.google\.com|\/api\/demo-init/);
      for(const [,file] of res.body.matchAll(/(?:from |import\()['"](\.\/[^'"]+)['"]/g))await visit(file.slice(2));
    }
    await visit(root.body.match(/<script type="module" src="\.\/([^"]+)"/)[1]);
    if(role==='staff')assert.equal([...seen].filter(s=>/owner|vault|drive|backup|sync\.mjs|pack\.mjs/.test(s)).length,0);
  }
});
