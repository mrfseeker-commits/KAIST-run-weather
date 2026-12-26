// Apply only in a disposable checkout, after edge/prepare.mjs.
import {readFileSync as read,writeFileSync as write,copyFileSync as copy} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const get=p=>read(p,'utf8'),one=p=>get('one/'+p);
function patch(p,a,b){
  const s=get(p);
  assert.equal(s.split(a).length,2,p+' marker '+a);
  write(p,s.replace(a,()=>b));
}
function block(p,a,b,t){
  const s=get(p),i=s.indexOf(a),j=s.indexOf(b,i+1);
  assert(i>=0&&j>i,p+' missing '+a+' or '+b);
  write(p,s.slice(0,i)+t+s.slice(j));
}
const owner='edge/owner/out/',web='team/yeomyeong/',oh=owner+'owner.html',sh=web+'staff.html',js=web+'staff.mjs';
copy('one/owner-ui.mjs',owner+'owner-ui.mjs');
copy('one/staff-session.mjs',web+'staff-session.mjs');
block(oh,'<button id="modelsOnly"','</div>','');
patch(oh,'운영진에게 이 링크와 개별 초대 파일, 인식 전용 파일만 전달하세요.','등록한 운영진은 이 주소로 다시 접속할 수 있습니다.');
block(oh,'일회용 초대 파일 발급','</p>',`일회용 초대 링크 만들기</button>
  <div id="sharePanel" hidden>
    <input id="inviteLink" readonly autocomplete="off" aria-label="일회용 초대 링크">
    <div class="pair"><button id="copyLink">링크 복사</button><button id="shareLink">카톡 등으로 공유</button></div>
  </div>
  <p class="fine">한 기기당 링크 하나 · 발급 후 15분 · 대기 포함 최대 20대. 먼저 등록한 사람이 명단을 받습니다. 카톡 1:1로만 보내세요. 링크를 잃어버리면 취소 후 다시 발급하세요.`);
patch(oh,'운영진에게는 개별 초대와 회원 자료가 없는 인식 전용 파일만 전달하세요.','운영진에게는 일회용 초대 링크만 전달하세요.');
block(sh,'    <h2>내 기기 연결','  </div>\n</section>',one('register.html'));
patch(sh,'<input id="models" type="file" hidden accept=".bin">','');
patch(js,'사진을 보며 직접 입력하거나, 인식 전용 파일로 인식을 설정하세요.','모델 설치를 다시 시도하세요.');
patch(js,'인식 자료가 없습니다. 코드를 다시 입력해 주세요.','앱을 다시 열어 인식 모델을 설치하세요.');
patch(sh,'처음 한 번 인식 전용 파일을 불러오세요.','모델 설치를 다시 시도하세요.');
block(sh,'<button id="setup"','</button>','<button id="setup" class="small">설치 재시도');
block(js,"$('redeem').onclick","$('refreshTeam').onclick",one('link.mjs')+one('register.mjs'));
block(js,"$('setup').onclick","$('reanalyze').onclick=()=>analyze();\nasync function start", "$('setup').onclick=prepareRecognition;\n");
patch(js,"$('workspace').hidden=false;$('access').hidden=true;$('leaveTeam').hidden=false;", "$('leaveTeam').hidden=false;prepareRecognition();");
patch(js,"$('invite').value='';", "installing?.abort();installing=null;$('installProgress').hidden=$('retryModel').hidden=true;joinText(message);");
patch(js,'try{ready=await P.hasAssets()}catch{ready=false}', 'ready=!!await P.loadAssets().catch(()=>null);');
patch(js,'loading=false;render();await session.start();', 'loading=false;render();await session.start();starting=false;await acceptLink(firstLink);firstLink="";');
const models=web+'models.mjs',table=get(models).split(']);')[0];
const size=8+[...table.matchAll(/,(\d+),'/g)].reduce((n,m)=>n+Number(m[1]),0);
assert(size>40000000);
const key='ym-'+createHash('sha256').update(table).digest('hex').slice(0,24)+'.bin';
write(models,get(models)+`\nexport const modelSize=${size},modelPath='/models/${key}';\n`);
console.log('Versioned model object',key,size);
patch('edge/team.mjs','if(expired.length){',`if(expired.length){
      s.expired=[...expired.map(({id,label,expires})=>({id,label,expires})),...(s.expired||[])].slice(0,20);`);
patch('edge/team.mjs',"case 'list':return {ok:true,", "case 'list':return {ok:true,expired:s.expired||[],");
patch('edge/team.mjs','s.devices.push({id:b.id,label,','s.expired=(s.expired||[]).filter(d=>d.label!==label);s.devices.push({id:b.id,label,');
patch('edge/entry.mjs',"if(p==='/health'){",`if(p==='/models/${key}'){
      const object=await env.MODELS?.get('${key}');
      if(!object||object.size!==${size})return json(503,{ok:false});
      return new Response(request.method==='HEAD'?null:object.body,{headers:{
        ...common,'Content-Type':'application/octet-stream','Content-Length':String(object.size)
      }});
    }
    if(p==='/health'){`);
// Same overlay can be applied to a disposable release staging copy without the test harness.
if(process.argv.includes('--app-only'))process.exit(0);
const lab='edge/edge-lab.mjs';
patch(lab,"if(path==='/api/team'&&role==='staff')", "if((path==='/api/team'||path.startsWith('/models/'))&&role==='staff')");
patch(lab,'{DB:db}',`{DB:db,MODELS:{async get(name){
          if(name!=='${key}')return null;
          const body=readFileSync(new URL('../fixtures/models.bin',import.meta.url));
          return {body,size:body.length};
        }}}`);
const run='edge-runner.mjs';
patch(run,"async function visit(role){","async function visit(role,ua){");
patch(run,"locale:'ko-KR',","...(ua?{userAgent:ua}:{}),locale:'ko-KR',");
block(run,"  const [download]=await Promise.all([\n    owner.waitForEvent('download',{timeout:30000}),owner.click('#issue')","async function analyze(",one('connect.mjs'));
block(run,"  step='최고관리자가 내보낸 인식 전용","  await staff.locator('#setupBar').waitFor({state:'hidden'});",`  step='자동 모델 설치와 재접속 캐시 확인';
  await visible(staff,'#badge','얼굴 인식 1명 · 회원 3명',90000);
`);
