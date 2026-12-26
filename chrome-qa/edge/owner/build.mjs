// Offline additive build. Never replace the installed personal app's release shell.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root = fileURLToPath(new URL('./',import.meta.url));
const qa = join(root,'../../team/yeomyeong');
const personal = join(root,'../../../yeomyeong');
const out = join(root,'out');
const original = name => readFileSync(join(personal,name),'utf8');
const tested = name => readFileSync(join(qa,name),'utf8');
const worker = process.argv[2] || 'https://staff-placeholder.example';
assert.match(worker,/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/);
assert.equal(new URL(worker).origin, worker);
assert.notEqual(worker,'https://mrfseeker-commits.github.io');
const change=(str,before,after)=>{
  assert.equal(str.split(before).length,2,'missing or duplicate marker '+before);
  return str.replace(before,()=>after);
};
const gate = original('gate.mjs');
const releaseHashes=JSON.parse(gate.match(/const HASH=(\{[^;]+\});/)[1]);
for(const [name,hash] of Object.entries(releaseHashes)){
  assert.equal(createHash('sha256').update(readFileSync(join(personal,name))).digest('hex'),hash,name);
}
for(const name of ['vault.mjs','gate.mjs','preview.mjs','sync.mjs','pack.mjs','merge.mjs','album.mjs','core.mjs','app.css'])assert.equal(tested(name),original(name),name);
const files = new Map();
function add(name,source=tested(name)){
  assert.match(name,/^[a-z-]+\.(mjs|html|css)$/);
  assert(!existsSync(join(personal,name)), 'Cannot overwrite '+name);
  assert(!files.has(name));
  files.set(name,source);
}
for(const f of ['device-store.mjs','inbox-codec.mjs','inbox-owner.mjs','inbox-plan.mjs','models.mjs','team.css'])add(f);
let codec=change(tested('team-codec.mjs'),
  'if(4*Math.ceil((plain.length+IV_BYTES+TAG_BYTES)/3)>MAX_BOX){plain.fill(0);throw invalid()}',
  "if(4*Math.ceil((plain.length+IV_BYTES+TAG_BYTES)/3)>MAX_BOX){plain.fill(0);throw Object.assign(Error('공유용 명단이 기기당 3 MB를 넘습니다. 운영진 명단을 갱신하지 않았습니다.'),{code:'limit'})}");
codec=codec.replaceAll("}catch{throw invalid()}finally{plain?.fill(0)}","}catch(e){if(e?.code==='limit')throw e;throw invalid()}finally{plain?.fill(0)}");
add('team-codec.mjs',codec);
let client=change(tested('team-client.mjs'),
  '      items.push({id,box:await sealBox(key,id,version+1,tag,dto)});',
  `      const box=await sealBox(key,id,version+1,tag,dto);
      // A fixed-length IV and tag give equal Base64 sizes for this snapshot on each device.
      if(box.length*devices.length>12*1024*1024)
        throw Object.assign(Error('공유 명단의 전체 전송량이 12 MiB를 넘습니다. 사용하지 않는 기기의 권한을 회수한 뒤 다시 갱신하세요.'),{code:'limit'});
      items.push({id,box});`);
add('team-client.mjs',client);
let transport=change(tested('team-transport.mjs'),"fetch('/api/team',{method:'POST'",`fetch('${worker}/api/team',{method:'POST',mode:'cors'`);
transport=change(transport,'ctrl.abort(),15000',"ctrl.abort(),body.op==='publish'||body.op==='inbox'?45000:15000");
transport=change(transport,"if(!response.ok)throw Error();","if(!response.ok&&![400,401,403,409,413,429].includes(response.status))throw Error();");
add('team-transport.mjs',transport);
add('owner-recovery.mjs',tested('recovery.mjs'));
const personalStart = original('app.mjs');
const swBlock = personalStart.slice(personalStart.indexOf("  if('serviceWorker' in navigator){"), personalStart.indexOf('// All sign-in'));
assert.match(swBlock,/navigator\.serviceWorker\.register\('\.\/sw.js'/);
const ownerStatus='최고관리자 전용 · 운영진 관리에는 인터넷 연결이 필요합니다.';
const registration=change(swBlock,"await navigator.serviceWorker.ready;$('offline').textContent='여명 v2.1.0 · 오프라인 실행 준비 완료';",
  `$('offline').textContent='${ownerStatus}';`);
let app = change(tested('owner-app.mjs'),"'./owner-cafe.mjs'","'./cafe-auth.mjs'");
app=change(app,"'./recovery.mjs?v=ym14'","'./owner-recovery.mjs'");
app=change(app,"  $('offline').textContent='최고관리자 전용 · 개인 동기화 후 운영진 명단 갱신';\n}\n",
  `  $('offline').textContent='${ownerStatus}';\n`+registration);
app=change(app,'운영진은 본인 전용 브라우저에서 설정하세요.','최고관리자 본인의 브라우저에서만 설정하세요.');
app=change(app,'담당자가 보낸 최신 백업을 선택하세요.','본인이 보관한 최신 백업을 선택하세요.');
app=change(app,'담당자에게 받은 Yeomyeong_Setup.bin 파일을 선택하세요.','최고관리자용 Yeomyeong_Setup.bin 파일을 선택하세요.');
app=change(app,'자동 백업, 이 기기의 회원 자료','승인 전 백업과 자동 백업, 관리자 인증, 이 기기의 회원 자료');
add('owner-app.mjs',app);
let ui = change(tested('owner-ui.mjs'),"const state=await admin.list(),out=$('deviceList');","const state=initial||await admin.list(),out=$('deviceList');");
ui=change(ui,'async function showList(){','async function showList(initial){');
ui=change(ui,'    await account.list();','    const initial=await account.list();');
ui=change(ui,'      await boot();await showList();','      await boot();await showList(initial);');
add('owner-ui.mjs',ui);
let page = tested('owner.html');
const csp=original('index.html').match(/connect-src [^;]+/)[0];
assert(csp.includes('https://script.googleusercontent.com'));
for(const lib of ['drive.mjs','cafe-auth.mjs'])assert(csp.includes(original(lib).match(/const endpoint='([^']+)'/)[1]));
page=change(page,"connect-src 'self';",csp+' '+worker+'/api/team;');
page=change(page,'<title>여명달리기 · 훈련 출석 등록 도우미</title>','<title>여명달리기 · 최고관리자</title>');
page=change(page,'서버에서 처음 발급한 최고관리자 파일을 본인의 기기에만 등록하세요. 운영진에게는 개별 초대 파일을 발급합니다.',
  '최고관리자 파일을 본인의 브라우저에만 등록하세요. 기존 회원 자료와 개인 Drive 연결은 같은 브라우저에서 그대로 사용합니다. 로그인할 때 인터넷에 연결해 주세요.');
page=change(page,'개인 Drive에 동기화된 명단에서 이름과 인식용 특징값만 공유합니다. 운영진은 회원을 변경할 수 없습니다.',
  '이 화면에서 개인 Drive 동기화가 끝나면 이름과 얼굴 인식용 특징값을 암호화해 운영진 기기에 공유합니다. 회원 자료 수정과 개선 요청 승인은 최고관리자만 할 수 있습니다.');
page=change(page,'  <label for="alias">',
  `  <p class="fine"><a class="boardLink" href="${worker}/" target="_blank" rel="noopener noreferrer">운영진 출석 앱 ↗</a> · 운영진에게 이 링크와 개별 초대 파일, 인식 전용 파일만 전달하세요.</p>
  <label for="alias">`);
page=change(page,'기기마다 한 장씩 발급하세요.','기기마다 한 장씩 발급하세요. 대기 중인 초대까지 최대 20대이며 명단 크기에 따라 달라집니다.');
page=change(page,'원본 사진은 보관하지 않습니다.','단체 사진 원본은 받지 않습니다. 검토용 얼굴 사진과 특징값은 암호화해 보관합니다.');
page=change(page,'반려하거나 30일이 지나면 요청 자료를 삭제합니다.','승인이나 반려를 마치거나 접수 후 30일이 지나면 요청함에서 얼굴 사진과 특징값을 삭제합니다.');
page=change(page,'홈 화면에 추가해 두면 다시 열기 편합니다.','이 최고관리자 페이지를 즐겨찾기에 저장하세요.');
page=change(page,'이 브라우저에서 관리자 로그아웃','이 브라우저에서 운영진 관리 로그아웃');
page=change(page,'</button>\n</div>\n</details>\n<div class="team-wrap"><p id="teamMsg"', '</button>\n  <p class="fine">로그아웃해도 이 브라우저의 개인 출석 앱, 회원 자료와 Drive 연결은 유지됩니다.</p>\n</div>\n</details>\n<div class="team-wrap"><p id="teamMsg"');
add('owner.html',page);
for(const [name,text] of files){
  assert(!/\/api\/(?:personal-drive|owner-cafe)|demo-owner|demo-staff|cafe-demo|owner-cafe\.mjs|localhost|127\.0\.0\.1/.test(text),name);
  const refs=[...text.matchAll(/(?:from\s*['"]|import\(['"]|src="|href="|url\()([a-z.\/-]+\.(?:html|css|mjs|svg|png))/gi)];
  for(const [,ref] of refs){
    const asset=ref.replace(/^\.\//,'');
    assert(files.has(asset)||existsSync(join(personal,asset)),name+' needs '+asset);
  }
}
const ids=Array.from(page.matchAll(/\bid="([^"]+)"/g),m=>m[1]);
assert.equal(new Set(ids).size,ids.length);
for(const name of ['owner-app.mjs','inbox-owner.mjs','owner-ui.mjs']){
  for(const [,id] of files.get(name).matchAll(/\$\('([^']+)'\)/g))assert(ids.includes(id),name+' needs #'+id);
}
mkdirSync(out,{recursive:true});
for(const name of readdirSync(out))assert(files.has(name),'Unexpected file: '+name);
for(const [name,content] of files){
  writeFileSync(join(out,name),content);
  if(name.endsWith('.mjs')){
    const check=spawnSync(process.execPath,['--check',join(out,name)],{encoding:'utf8'});
    assert.equal(check.status,0,check.stderr);
  }
}
console.log('Build OK',files.size,'additions.',Object.keys(releaseHashes).length,'personal release hashes match.',ids.length,'unique IDs.',worker);
