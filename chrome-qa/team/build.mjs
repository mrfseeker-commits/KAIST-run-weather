import {readFileSync as read, writeFileSync as write, copyFileSync as copy} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('./',import.meta.url)));
const input='inputs/yeomyeong/',out='yeomyeong/';
const load=name=>read(input+name,'utf8');
const src=name=>read('src/'+name,'utf8');
const put=(k,v)=>write(out+k,v);
function splice(s,start,end,replacement=''){
  const a=s.indexOf(start),b=s.indexOf(end,a+start.length);
  if(a<0||b<0)throw Error('Missing build marker '+start);
  return s.slice(0,a)+replacement+s.slice(b);
}
const page=s=>s.replace(/<link rel="manifest".*\n/,'')
 .replace(/connect-src [^;]+;/,"connect-src 'self';")
 .replace('</head>','<link rel="stylesheet" href="team.css">\n</head>');
const html=page(load('index.html'));
let h=splice(html,'<header>','<main>',src('access.html'));
h=splice(h,'<button id="syncStatus"','<section class="block" id="draft"');
h=splice(h,'<button id="backgroundEdit"','</section>');
h=splice(h,'<div id="setupBar"','<div id="board"',`<div id="setupBar" hidden><div><strong>얼굴 인식 준비</strong><p>처음 한 번 인식 전용 파일을 불러오세요.</p></div><button id="setup" class="small">설정</button><input id="models" type="file" hidden accept=".bin"></div>
<button id="reanalyze" hidden>최신 명단으로 다시 인식</button>\n`);
h=splice(h,'<div class="privacy">','</main>',`<p class="privacy">얼굴은 이 기기에서 분석합니다. 게시할 때 선택한 사진과 명단, 후기를 전달합니다. 개선 요청은 얼굴별 동의를 확인할 때만 별도로 전송합니다. 인터넷 연결이 끊기면 명단과 작성 화면이 초기화됩니다.</p>\n`);
put('staff.html',h.replace('</footer>','</footer></div>').replace('./app.mjs?v=ym14','./staff.mjs').replace('여명달리기 · 훈련 출석 등록 도우미','여명달리기 · 운영진 출석'));
put('team.css',src('team.css'));
const original=load('app.mjs');
let s=splice(original,'import {checkRelease}',"import {createAlbum}",`import {openStaff} from './staff-session.mjs';
import {proposalPanel} from './inbox-staff.mjs';
import * as P from './models.mjs';
import {detectFaces,matchFaces} from './core.mjs';
import {loginCafe,callCafe} from './cafe-auth.mjs';
const emptyRoster=()=>({choices:[],references:Object.create(null),samples:Object.create(null)});
`);
s=splice(s,'async function save(next)','function badge()')
.replace('V.createGallery()','emptyRoster()')
.replace('얼굴 등록 ','얼굴 인식 ').replace('등록 파일과 코드로','인식 전용 파일로')
.replace('수정하거나 등록할 수 있어요.','오늘의 출석만 수정할 수 있어요.')
.replace("  $('backgroundEdit').disabled=busy||loading||!selected||album.pending;","  $('reanalyze').disabled=busy||loading;")
.replace("'pick','manage','add'","'pick','add'").replace("backgroundText='';album.reset();","album.reset();$('reanalyze').hidden=true;");
s=splice(s,"    action('얼굴 등록 · 보강'","    group(btn('이름 지우기'");
s=splice(s,'// Transfer a clean','// The forecast homepage');
s=splice(s,'async function start()','// All sign-in',src('staff-start.js'));
s=s.replace("if(!selected||!ready||busy)return;","if(!selected||!ready||busy||!await verifyNow()||busy)return;\n  const ticket=generation;$('reanalyze').hidden=true;")
.replace("    const suggested=matchFaces","    if(ticket!==generation||!session.isActive())return;\n    const suggested=matchFaces")
.replace("if(!file||busy)return;","if(!file||busy||!session.isActive())return;\n  const ticket=generation;")
.replace("    const {width:w,height:h}=bitmap","    if(ticket!==generation||!session.isActive()){bitmap.close();return}\n    const {width:w,height:h}=bitmap")
.replace("if(!value||copying)return;","if(!value||copying||!session.isActive())return;")
.replace("  if(signing){","  if(!session.isActive())return;\n  if(signing){")
.replace("loginCafe(signing.signal)","loginCafe(signing.signal,session.proof)")
.replace("if(signing.signal.aborted)return;","if(signing.signal.aborted||!session.isActive())return;")
.replace("callCafe('logout',{session:old.session},10000)","callCafe('logout',{session:old.session},10000,undefined,session.proof)")
.replace("if(reviewing||sheet.open)return;","if(reviewing||sheet.open||!await verifyNow()||reviewing||sheet.open)return;\n  const gen=generation;")
.replace("callCafe('prepare',{session:account.session,digest})","callCafe('prepare',{session:account.session,digest},24000,undefined,session.proof)")
.replace('      const now=currentPost();',`      if(!await verifyNow()||spent||gen!==generation||!sheet.open||!panel.contains(agree)||!flag.checked)return;
      const now=currentPost();`)
.replace("photos.length>1?110000:70000);","photos.length>1?110000:70000,undefined,session.proof);\n        if(gen!==generation||!session.isActive())return;")
.replace("if(!e.rejected)return outcome(null);","if(gen!==generation||!session.isActive())return;\n        if(!e.rejected)return outcome(null);")
.replace("    if(e.message.includes('로그인'))disconnect('네이버에 다시 로그인해 주세요.');\n    draftIssue", "    if(gen!==generation||!session.isActive())return;\n    if(e.message.includes('로그인'))disconnect('네이버에 다시 로그인해 주세요.');\n    draftIssue");
s=s.replace("  copying=true;renderPost();","  const copyGeneration=generation;copying=true;renderPost();")
.replace("    await navigator.clipboard.writeText(value);","    await navigator.clipboard.writeText(value);if(copyGeneration!==generation||!session.isActive())return;")
.replace("    const area=el('textarea');","    if(copyGeneration!==generation||!session.isActive())return;\n    const area=el('textarea');");
s=s.replace("input.value=n;go()","input.value=n;input.dispatchEvent?.(new Event('input'));go()")
  .replace("view((i+1)+'번 얼굴 확인',portrait(f),a,picker(a,other),",src('staff-proposal.js'))
  .replace("action('오늘 명단에 반영',()=>set(validated())),","action('오늘 명단에 반영',attend),");
put('staff.mjs',s);
for(const a of ['naver.mjs','naver.html','app.css','album.mjs','core.mjs','icon.svg','icon192.png','icon512.png','sunrise.svg','ort.wasm.bundle.min.mjs','ort-wasm-simd-threaded.mjs'])copy(input+a,out+a);
let p=load('pack.mjs').slice(load('pack.mjs').indexOf('const packFiles'));
p=splice(p,'export async function importPack','const packDb',`export async function importModels(file){
  packCheck(file.size===8+packAssetSize,packAssetError);
  packCheck(await file.slice(0,8).text()==='YMMODEL1',packAssetError);
  const obj={};let i=8;
  for(const [name,size] of packFiles){
    obj[name]=new Uint8Array(await file.slice(i,i+size).arrayBuffer());i+=size;
  }
  await saveAssets(obj);
}
export async function modelFile(){
  const assets=await loadAssets();
  if(!assets)throw Error('이 기기에 인식 모델이 없습니다.');
  return new Blob(['YMMODEL1',...packFiles.map(([k])=>assets[k])],{type:'application/octet-stream'});
}\n`);
p=p.replace(/const packFormatError=.*;/,"const packFormatError='인식 전용 파일을 확인하세요.';").replace('초기 설정 파일','인식 전용 파일');
put('models.mjs',p);
// Owner connector. Use a verified, already-synced v2 snapshot. The personal
// Drive write path and its optimistic concurrency checks are left intact.
let owner=original;
owner="import {ownerUI} from './owner-ui.mjs';\n"+owner.slice(0,owner.lastIndexOf('start();'))+src('owner-hook.js');
owner=owner.replace("}).finally(()=>{syncJob=null;applying=false});",
  "}).then(()=>{setTimeout(()=>office.afterSync(),0)}).finally(()=>{syncJob=null;applying=false});");
owner=splice(owner,"  if('serviceWorker' in navigator){","// All sign-in","  $('offline').textContent='최고관리자 전용 · 개인 동기화 후 운영진 명단 갱신';\n}\n");
owner=owner.replace("다른 날 밝게", "공유 기기가 있으면 운영진에게 인식용 특징값도 전달됩니다. 다른 날 밝게")
.replace("개인 연결 파일을 전달하지 마세요. 암호화 백업은 연결 정보가 없는 별도 사본입니다. 이후 변경이나 삭제는 자동 반영되지 않습니다.","개인 연결 파일이나 회원 백업을 전달하지 마세요. 운영진 관리에서 일회용 초대를 발급하세요.");
owner=owner.replace('await P.eraseAssets();sheet.close();location.reload();','await P.eraseAssets();await office.clearSession();sheet.close();location.reload();')
 .replace("  if(!record)throw Error(slot===","  if(!record&&slot==='approval')throw Error('이 기기에 승인 전 백업이 없습니다.');\n  if(!record)throw Error(slot===")
 .replace("view(slot==='migration'?", "view(slot==='approval'?'일괄 승인 전 백업 내보내기':slot==='migration'?")
 .replace("a.download=(slot==='migration'?", "a.download=(slot==='approval'?'Yeomyeong_PreApproval_':slot==='migration'?");
put('owner-app.mjs',owner);
let adminPage=html.replace('<header>',src('owner-header.html')+'<header>')
.replace('</footer>','</footer></div>').replace('./app.mjs?v=ym14','./owner-app.mjs')
.replace(/<p>운영진은 최초 설정.*<\/p>/,'<p>운영진에게는 개별 초대와 회원 자료가 없는 인식 전용 파일만 전달하세요.</p>');
put('owner.html',adminPage);
for(const a of ['drive.mjs','vault.mjs','merge.mjs','sync.mjs','pack.mjs','preview.mjs','recovery.mjs','gate.mjs'])copy(input+a,out+a);
put('recovery.mjs',load('recovery.mjs')
  .replace("store.delete('migration')","store.delete('migration');store.delete('approval')")
  .replace("['previous','migration']","['previous','migration','approval']"));
// The original Naver authorization flow remains separate from the team proof.
// The staff app passes the latter only to the same-origin team bridge.
let cafe=load('cafe-auth.mjs').replace(/const endpoint=.*;/,"const endpoint='/api/cafe';")
.replace('timeout=24000,signal)','timeout=24000,signal,proof)')
.replace("'Content-Type':'text/plain;charset=utf-8'","'Content-Type':'application/json'")
.replace("redirect:'follow'","redirect:'error'").replace('JSON.stringify({...fields,action})','JSON.stringify({action,fields,proof:proof()})')
.replace('loginCafe(signal)','loginCafe(signal,proof)').replaceAll(',24000,signal);',',24000,signal,proof);');
put('cafe-auth.mjs',cafe);
// No release or deploy command. Staged connectors target relative paths.
// A real adapter must be selected independently before any production use.
put('drive.mjs',load('drive.mjs')
  .replace(/const endpoint=.*;/,"const endpoint='/api/personal-drive';")
  .replace(/  if\(!\/\^https:.*$/m,"  if(endpoint!=='/api/personal-drive')fail('error');")
  .replace("redirect:'follow'","redirect:'error'"));
put('owner-cafe.mjs',load('cafe-auth.mjs').replace(/const endpoint=.*;/,"const endpoint='/api/owner-cafe';").replace("redirect:'follow'","redirect:'error'"));
put('owner-app.mjs',owner.replace("from './cafe-auth.mjs'","from './owner-cafe.mjs'"));
put('cafe-demo.mjs',cafe.slice(0,cafe.indexOf('function checkRequest'))+src('cafe-demo.js'));
put('demo-owner.mjs',`import {ownerCredential} from './team-client.mjs';
import {deviceStore} from './device-store.mjs';
async function storageForDemo(){return (await deviceStore('owner').load()).text}
`+src('demo-boot.js')+owner.replace('boot:start','boot:demoBoot')
  .replace('ready=!!g&&await P.hasAssets();','ready=!!g;')
  .replace("  if(!assets){ready=false;", "  if(!assets){")
  .replace("    const g=await V.loadVault();","    const g=await V.loadVault();"));
put('demo-staff.mjs',s.replace("from './cafe-auth.mjs'","from './cafe-demo.mjs'")
  .replace('카페에 등록했습니다.','모의 게시 완료 · 실제 전송 없음')
  .replace('이미 등록된 후기입니다.','이미 검사한 모의 후기입니다.')
  .replace('네이버 로그인 완료','모의 로그인 완료')
  .replace(/link.href=id\?.*;/,"link.href='#';link.textContent='연습 화면으로 돌아가기';")
  .replace("  $('setupBar').hidden=loading||ready;","  $('setupBar').hidden=true;")
  +src('demo-seed.js'));
const banner='<div class="demo">가상 자료 전용 · 실제 Drive와 네이버 전송 없음</div>';
function preview(k,entry){
  return read(out+k,'utf8').replace('<body>','<body>'+banner)
    .replace(/<script type="module" src=".*?"/,'<script type="module" src="./'+entry+'"')
    .replace(/<a [^>]+>[^<>]*<\/a>/g,'');
}
put('demo-owner.html',preview('owner.html','demo-owner.mjs')
  .replace('id="teamAdmin"','id="teamAdmin" open')
  .replace('id="modelsOnly"','hidden id="modelsOnly"').replace('id="cafeBox"','id="cafeBox" hidden'));
put('demo-staff.html',preview('staff.html','demo-staff.mjs')
  .replace('<button id="pick"','<button class="primary" id="simulate">가상 회원 3명 인식하기</button><button hidden id="pick"')
  .replaceAll('네이버 로그인','모의 로그인').replace('여명 카페에 올리기','모의 후기 게시'));
