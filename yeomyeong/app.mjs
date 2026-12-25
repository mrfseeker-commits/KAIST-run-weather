import * as V from './vault.mjs';
import * as P from './pack.mjs';
import {detectFaces,matchFaces} from './core.mjs';
const $=id=>document.getElementById(id), sheet=$('sheet'), panel=$('panel'), image=$('frame'), manual=$('manual');
let gallery=V.createGallery(),ready=false,faces=[],extras=[],busy=false,engine,timeout,copying=false,selected=false,loading=true;
const neat=n=>String(n).normalize('NFC').trim().replace(/\s+/gu,' ');
const key=n=>neat(n).replace(/\s/g,'').toLowerCase();
const nameOf=n=>gallery.choices.find(a=>key(a)===key(n))||neat(n);
const countFaces=()=>Object.keys(gallery.references).length;
const names=()=>faces.map(f=>f.name).filter(Boolean).concat(extras);
const includes=(list,n)=>list.some(m=>key(m)===key(n));
function clean(n){
  n=nameOf(n);
  if(!n||n.length>48||!(/[\p{L}\p{N}]/u).test(n)||/[\s,，、|;/?？\\<>\u0000-\u001F]/u.test(n)&&!gallery.choices.includes(n))throw Error('한 사람의 이름을 정확히 입력하세요.');
  return n;
}
function el(tag,text='',cls=''){
  const a=document.createElement(tag);a.className=cls;if(text)a.textContent=text;return a;
}
function btn(label,fn,cls=''){const b=el('button',label,cls);b.onclick=fn;return b}
function field(label,val='',type='text'){
  const a=el('input');a.type=type;a.autocomplete='off';a.placeholder=label;a.setAttribute('aria-label',label);a.value=val;a.spellcheck=false;a.autocapitalize='off';return a;
}
function paragraph(s,cls=''){return el('p',s,cls)}
function group(...items){const l=el('div','','pair');l.append(...items);return l}
function checkLabel(text){
  const label=el('label','','check'),a=el('input');a.type='checkbox';label.append(a,text);return label;
}
function notice(msg){clearTimeout(timeout);$('toast').textContent=msg;$('toast').hidden=false;timeout=setTimeout(()=>$('toast').hidden=true,3400)}
function view(title,...items){
  $('title').textContent=title;panel.replaceChildren(...items);
  if(!sheet.open)sheet.showModal();sheet.scrollTop=0;
}
$('close').onclick=()=>sheet.close();
sheet.onclose=()=>{if(!sheet.open)panel.replaceChildren()};
function action(label,run,cls='primary'){
  const b=btn(label,async()=>{
    if(b.disabled)return;
    const err=panel.querySelector('.error');err?.remove();
    const parts=[...panel.querySelectorAll('button')].filter(x=>!x.disabled);
    for(const a of parts)a.disabled=true;
    $('close').disabled=true;sheet.oncancel=e=>e.preventDefault();
    try{await run(b)}
    catch(e){
      if(!sheet.open){notice(e.message);return}
      const msg=paragraph(e.message,'error');msg.setAttribute('role','alert');panel.append(msg);msg.scrollIntoView({block:'nearest'});
    }finally{
      for(const a of parts)a.disabled=false;
      $('close').disabled=false;sheet.oncancel=null;
    }
  },cls);
  return b;
}
function confirmChange(title,text,fn,label='삭제'){
  view(title,paragraph(text,'info'),group(btn('취소',()=>sheet.close(),'light'),action(label,fn,'danger')));
}
async function save(next){gallery=await V.saveVault(next);render()}
function badge(){
  $('badge').textContent=ready?'얼굴 등록 '+countFaces()+'명 · 회원 '+gallery.choices.length+'명':'사진 한 장으로 출석 확인';
  $('setupBar').hidden=loading||ready;
  if(!ready&&selected)$('status').textContent='사진을 보며 직접 입력하거나, 등록 파일과 코드로 인식을 설정하세요.';
}
function portrait(f){
  const c=el('canvas','','portrait');c.width=180;c.height=180;
  const [x,y,w,h]=f.box,side=1.55*Math.max(w,h),ctx=c.getContext('2d');
  ctx.drawImage(image,x+w/2-side*.5,y+h/2-side*.51,side,side,0,0,180,180);return c;
}
function render(){
  badge();
  const list=names(), n=list.length, missing=faces.filter(f=>!f.name&&!f.skip).length;
  $('faces').replaceChildren();$('marks').replaceChildren();$('extras').replaceChildren();
  $('photo').hidden=!selected;$('hero').hidden=selected;
  $('hint').textContent=faces.length?'사진 왼쪽부터 순서대로 확인하세요. 얼굴을 누르면 수정하거나 등록할 수 있어요.':'사진에 빠진 촬영자나 신입도 직접 추가할 수 있어요.';
  faces.forEach((f,i)=>{
    const [x,y,w]=f.box;
    const pin=btn(String(i+1),()=>edit(i),'pin'+(f.name?'':' unsure'));
    pin.style.left=Math.max(4,Math.min(96,(x+w/2)/image.width*100))+'%';
    pin.style.top='max(24px,'+(100*y/image.height)+'%)';
    pin.setAttribute('aria-label',(i+1)+'번 얼굴 수정');
    $('marks').append(pin);
    const r=btn('',()=>edit(i),'entry');
    r.append(el('span',String(i+1),'num'),portrait(f),el('span',f.name||(f.skip?'제외함':'이름 확인'),f.name?'name':'unread'),
      el('span',f.name?(f.manual?'직접 입력':'인식 후보'):(f.skip?'다시 선택':'입력하기'),'meta'),el('span','›','chev'));
    $('faces').append(r);
  });
  extras.forEach((a,i)=>$('extras').append(btn(a+'  ×',()=>editExtra(i))));
  $('count').textContent=n+'명';$('total').querySelector('b').textContent=String(n);
  $('copy').disabled=!n||busy||copying;
  $('reset').disabled=!(selected||n||manual.value)||busy;
  for(const id of ['take','pick','manage','add','setup','manual'])$(id).disabled=busy||loading;
  $('warn').textContent=missing?'이름을 확인하지 않은 '+missing+'명은 복사에서 빠집니다.':faces.length?'이름과 촬영자 참석 여부를 확인하고 복사하세요.':'';
  const kind=$('fmt').value;
  let out=list.map((a,i)=>((!i)?'':kind==='comma'?', ':(kind==='plain'||i%5!==0)?' ':'\n')+a).join('');
  if(n&&kind==='count')out='참석자 ('+n+'명)\n'+out;
  $('out').value=out;$('out').rows=Math.max(2,out.split('\n').length);
  if(!busy&&ready&&selected&&faces.length)$('status').textContent='얼굴 '+faces.length+'명 · 이름 입력 '+faces.filter(x=>x.name).length+'명'+(missing?' · 확인 필요 '+missing+'명':'');
  quick();
}
function quick(){
  const q=key(manual.value);
  $('quick').replaceChildren();
  if(!q||busy)return;
  for(const n of gallery.choices.filter(n=>key(n).includes(q)&&!includes(names(),n)).slice(0,10))$('quick').append(btn('+ '+n,()=>addNames(n),'light small'));
}
function addNames(raw){
  if(busy||!raw.trim())return;
  try{
    const array=gallery.choices.includes(neat(raw))?[neat(raw)]:raw.split(/[\s,，、;]+/u).filter(Boolean).map(clean);
    const earlier=extras.length;
    for(const n of array)if(!includes(names(),n))extras.push(n);
    if(extras.length-earlier<array.length)notice('이미 있는 이름은 한 번만 포함했습니다.');
    manual.value='';render();
  }catch(e){notice(e.message)}
}
manual.oninput=()=>{quick();$('reset').disabled=false};
manual.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)addNames(manual.value)};
$('add').onclick=()=>addNames(manual.value);
$('fmt').onchange=render;
function picker(input,omit=[]){
  const chips=el('div','','chips');
  const go=()=>{
    chips.replaceChildren();
    gallery.choices.filter(n=>key(n).includes(key(input.value))&&!includes(omit,n)).slice(0,12).forEach(n=>{
      chips.append(btn(n,()=>{input.value=n;go()},'light small'));
    });
  };
  input.oninput=go;go();return chips;
}
function editExtra(i){
  const a=field('참석자 이름',extras[i]);
  view('직접 추가한 참석자',a,picker(a,names()),action('이름 수정',()=>{
    const n=clean(a.value);
    if(key(n)!==key(extras[i])&&includes(names(),n))throw Error('이미 명단에 있는 이름입니다.');
    extras[i]=n;sheet.close();render();
  }),action('오늘 명단에서 빼기',()=>{extras.splice(i,1);sheet.close();render()},'danger'));
}
function edit(i){
  const f=faces[i],a=field('회원 이름',f.name);
  const other=faces.filter(x=>x!==f).map(x=>x.name).concat(extras);
  function validated(){
    const n=clean(a.value);
    if(includes(other,n))throw Error('이미 명단에 있습니다. 다른 칸의 이름을 먼저 지워 주세요.');
    return n;
  }
  function set(n){f.name=n;f.skip=false;f.manual=true;sheet.close();render()}
  view((i+1)+'번 얼굴 확인',portrait(f),a,picker(a,other),
    action('오늘 명단에 반영',()=>set(validated())),
    action('얼굴 등록 · 보강',()=>{
      const n=validated(),total=gallery.samples[n]||0;
      const agree=checkLabel('본인에게 얼굴 인식 등록 동의를 받았고, 사진과 이름이 일치합니다.');
      view('얼굴 '+(total?'보강':'등록'),portrait(f),el('strong',n+'  ·  기존 '+total+'건'),
      paragraph('이 휴대폰에 얼굴 특징값을 저장합니다. 다른 날 밝게 찍힌 사진을 3~5장 정도 모아 두세요.','info'),agree,
      action('확인하고 저장',async()=>{
        if(!agree.firstChild.checked)throw Error('등록 동의와 이름을 확인해 주세요.');
        await save(V.addSample(gallery,n,f.vec));set(n);notice(n+' 회원의 등록 자료를 저장했습니다.');
      }),btn('이전',()=>edit(i),'light'));
    },'light'),
    group(btn('이름 지우기',()=>set(''),'light'),btn('오늘 제외',()=>{f.name='';f.skip=true;sheet.close();render()},'danger')));
}
function clearToday(){
  faces=[];extras=[];manual.value='';selected=false;image.width=1;image.height=1;$('status').textContent='';render();
}
$('reset').onclick=()=>confirmChange('오늘 명단 초기화','현재 사진과 작성 중인 명단을 지웁니다. 등록한 회원 정보는 유지됩니다.',()=>{clearToday();sheet.close()},'초기화');
async function copyList(){
  if(!names().length||busy)return;
  if(manual.value.trim()){notice('입력 중인 이름을 먼저 추가하거나 지워 주세요.');manual.focus();return}
  const output=$('out');let ok=false;
  try{await navigator.clipboard.writeText(output.value);ok=true}catch{
    output.focus();output.select();output.setSelectionRange(0,output.value.length);
    try{ok=document.execCommand('copy')}catch{}
  }
  notice(ok?names().length+'명 복사 완료 · 카페에 붙여넣으세요.':'명단을 길게 눌러 복사하세요.');
}
$('copy').onclick=()=>{
  const left=faces.filter(f=>!f.skip&&!f.name).length;
  if(left)view('확인할 얼굴이 '+left+'명 있어요',paragraph('이름이 있는 '+names().length+'명만 복사됩니다.','info'),
    btn('첫 번째 미확인 얼굴 보기',()=>edit(faces.findIndex(f=>!f.skip&&!f.name))),
    btn('현재 명단만 복사',()=>{sheet.close();copyList()},'primary'));
  else copyList();
};
async function loadEngine(){
  if(engine)return engine;
  const assets=await P.loadAssets();
  if(!assets){ready=false;throw Error('인식 자료가 없습니다. 코드를 다시 입력해 주세요.')}
  const ort=await import('./ort.wasm.bundle.min.mjs');
  ort.env.wasm.numThreads=1;ort.env.wasm.proxy=false;
  ort.env.wasm.wasmPaths={mjs:new URL('./ort-wasm-simd-threaded.mjs',import.meta.url).href};
  ort.env.wasm.wasmBinary=assets.wasm;ort.env.logLevel='error';
  const opt={executionProviders:['wasm'],graphOptimizationLevel:'all',enableCpuMemArena:false,enableMemPattern:false};
  const det=await ort.InferenceSession.create(assets.det,opt);
  try{
    const rec=await ort.InferenceSession.create(assets.rec,opt);
    engine={ort,det,rec};return engine;
  }catch(e){await det.release();throw e}
}
const delay=()=>new Promise(resolve=>setTimeout(resolve,15));
async function analyze(){
  if(!selected||!ready||busy)return;
  busy=true;render();$('status').textContent='이 기기에서 얼굴 인식을 준비하고 있습니다…';
  await delay();
  try{
    const {ort,det,rec}=await loadEngine();
    const data=image.getContext('2d').getImageData(0,0,image.width,image.height);
    const result=await detectFaces(ort,det,rec,data,p=>{$('status').textContent='사진 분석 중  '+Math.round(p*100)+'%'});
    const suggested=matchFaces(result,gallery);
    faces=result.map((f,i)=>({...f,name:includes(extras,suggested[i])?'':suggested[i]}));
    if(!faces.length)$('status').textContent='얼굴을 찾지 못했습니다. 더 밝은 사진을 선택하거나 이름을 직접 입력하세요.';
  }catch(e){
    $('status').textContent='분석을 마치지 못했습니다. 작은 사진으로 다시 시도하거나 명단을 직접 작성하세요. '+(/[가-힣]/.test(e.message)?e.message:'');
  }finally{busy=false;render()}
}
async function choose(file){
  if(!file||busy)return;
  busy=true;render();$('status').textContent='사진을 여는 중…';
  let done=false;
  try{
    const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
    const {width:w,height:h}=bitmap,scale=Math.min(1,2560/Math.max(w,h));
    image.width=Math.max(1,Math.round(w*scale));image.height=Math.max(1,Math.round(h*scale));
    image.getContext('2d',{willReadFrequently:true}).drawImage(bitmap,0,0,image.width,image.height);bitmap.close();
    selected=true;faces=[];done=true;
  }catch{notice('사진을 열 수 없습니다. JPG 또는 PNG 사진을 선택해 주세요.');$('status').textContent=''}
  finally{busy=false;render()}
  if(done)await analyze();
}
for(const [b,id] of [['take','rear'],['pick','library']]){
  $(b).onclick=()=>$(id).click();
  $(id).onchange=e=>{
    const file=e.target.files[0];e.target.value='';
    if(!file)return;
    if(faces.length)confirmChange('사진 바꾸기','사진에서 확인한 이름은 새로 분석합니다. 따로 추가한 이름은 남습니다.',()=>{sheet.close();choose(file)},'사진 바꾸기');
    else choose(file);
  };
}
function importScreen(backup=false){
  const file=field(backup?'회원 백업 선택':'등록 파일 선택','','file');
  const code=field(backup?'백업 비밀번호':'등록 코드 붙여넣기','','password');
  const codeFile=field('코드 파일 선택','','file');
  const show=checkLabel('입력한 내용 보기');
  show.firstChild.onchange=()=>code.type=show.firstChild.checked?'text':'password';
  const codeSelect=el('details');codeSelect.append(el('summary','코드 파일(.txt)로 입력하기'),codeFile);
  codeFile.onchange=async()=>{
    const f=codeFile.files[0];if(!f)return;
    if(f.size>150){code.value='';codeSelect.querySelector('summary').textContent='코드 텍스트 파일을 다시 선택하세요.';return}
    code.value=(await f.text()).trim();codeSelect.open=false;codeSelect.querySelector('summary').textContent='코드 파일 입력 완료';
  };
  const hasData=gallery.choices.length>0;
  const replace=checkLabel('기존 회원 자료를 방금 선택한 파일로 교체합니다.');
  const apply=action(backup?'백업 복원':'등록 파일 열기',async b=>{
    const fileData=file.files[0];if(!fileData||!code.value.trim())throw Error('파일과 '+(backup?'비밀번호':'등록 코드')+'를 확인하세요.');
    if(hasData&&!replace.firstChild.checked)throw Error('교체 여부를 확인하세요. 변경 전 백업을 권장합니다.');
    const before=b.textContent;b.textContent='자료를 확인하고 있습니다…';
    try{
      let next;
      if(backup){
        if(fileData.size>16*1024*1024)throw Error('최초 등록 파일은 ‘얼굴 인식 설정’에서 열어 주세요.');
        next=await V.importBackup(await fileData.arrayBuffer(),code.value);
      }else{
        const {gallery:g,assets}=await P.importPack(fileData,code.value);
        await P.saveAssets(assets);next=g;
      }
      gallery=await V.saveVault(next);ready=await P.hasAssets();
      code.value='';sheet.close();
      for(const f of faces)if(!f.manual&&!f.skip)f.name='';
      render();notice('회원 '+gallery.choices.length+'명 · 얼굴 등록 '+countFaces()+'명');
      if(ready&&selected&&!faces.length)await analyze();
    }finally{b.textContent=before}
  });
  view(backup?'회원 백업 복원':'얼굴 인식 설정',
    paragraph(backup?'담당자가 보낸 최신 백업을 선택하세요. 복원하면 이 기기의 회원 자료를 모두 교체합니다.':'담당자에게 받은 Yeomyeong_Setup.bin 파일을 선택하세요. 사진이나 회원 자료를 서버로 보내지 않습니다.','info'),
    file,code,...(backup?[]:[codeSelect]),show,...(hasData?[replace]:[]),apply,
    paragraph('공용 기기에서는 등록하지 마세요. 이 브라우저를 여는 사람은 저장된 회원 자료를 사용할 수 있습니다.'));
}
function exportScreen(){
  const pass=field('백업 비밀번호 8자 이상','','password'),pass2=field('비밀번호 확인','','password');
  view('회원 자료 내보내기',
    paragraph('신입과 추가한 얼굴 자료가 포함된 전체 명단입니다. 최초 설정을 마친 운영진에게 파일과 비밀번호를 따로 전달하세요.','info'),pass,pass2,
    action('암호화 백업 다운로드',async()=>{
      if(pass.value!==pass2.value)throw Error('두 비밀번호가 다릅니다.');
      const bytes=await V.exportBackup(gallery,pass.value);
      const a=el('a');a.download='Yeomyeong_Backup_'+new Date().toISOString().slice(0,10)+'.bin';
      a.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));document.body.append(a);
      a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
      pass.value=pass2.value='';sheet.close();notice('다운로드 폴더에서 백업을 확인하세요.');
    }),paragraph('백업 비밀번호는 복구할 수 없습니다. 길고 고유한 비밀번호를 사용하세요.'));
}
function member(name){
  const a=field('이름',name), specs=V.samplesFor(gallery,name);
  const rows=specs.map((s,i)=>{
    const row=el('div','','sampleRow');
    const text=s.base?'기본 등록 묶음 · '+s.count+'건':s.date+' 등록 · '+(i+1)+'번';
    row.append(el('span',text),btn('삭제',()=>confirmChange('얼굴 자료 삭제',name+' 회원의 '+text+'을 지웁니다.',async()=>{
      await save(V.removeSample(gallery,name,s.id));member(name)
    }),'small danger'));
    return row;
  });
  view(name+' 회원',a,action('이름 수정',async()=>{
    const n=neat(a.value);
    if(key(n)!==key(name)&&includes(names(),n))throw Error('오늘 명단에 같은 이름이 있습니다.');
    await save(V.renameMember(gallery,name,n));
    extras=extras.map(x=>x===name?n:x);for(const f of faces)if(f.name===name)f.name=n;
    render();members();
  },'light'),paragraph('얼굴 등록 '+(gallery.samples[name]||0)+'건 · 보강은 오늘 사진에서 해당 얼굴을 누르세요.','info'),
  ...rows,btn('회원 삭제',()=>confirmChange('회원 삭제',name+' 회원의 이름과 얼굴 자료를 이 브라우저에서 지웁니다. 별도로 보관한 백업이나 다른 기기에는 남습니다.',async()=>{
    await save(V.removeMember(gallery,name));for(const f of faces)if(f.name===name)f.name='';
    extras=extras.filter(n=>n!==name);render();members();
  }),'danger'),btn('회원 목록',members,'light'));
}
function members(){
  const a=field('이름 검색 또는 신입 이름 입력'),chips=el('div','','chips');
  const update=()=>{
    chips.replaceChildren();
    for(const n of gallery.choices.filter(n=>key(n).includes(key(a.value)))){
      chips.append(btn(n+(gallery.samples[n]?' · '+gallery.samples[n]:''),()=>member(n),gallery.samples[n]?'small':'small light'));
    }
  };
  a.oninput=update;update();
  const add=action('이름 추가',async()=>{const n=clean(a.value);await save(V.addMember(gallery,n));members()},'small');
  const bar=el('div','','row');bar.append(a,add);
  const stat=paragraph('회원 '+gallery.choices.length+'명 · 얼굴 등록 '+countFaces()+'명\n이름 옆 숫자는 얼굴 자료 수입니다.','info');
  stat.style.whiteSpace='pre-line';
  const wipe=btn('이 기기의 자료 삭제',()=>confirmChange('기기 자료 삭제','이 기기의 등록 정보와 얼굴 인식 파일, 오늘 명단을 모두 지웁니다. 다시 쓰려면 등록 파일과 코드가 필요합니다.',async()=>{
    await V.wipeVault();gallery=V.createGallery();ready=false;clearToday();
    await P.eraseAssets();sheet.close();location.reload();
  }),'text');
  view('회원 관리',stat,bar,chips,
    paragraph('신입은 이름만 먼저 저장해도 됩니다. 얼굴 등록은 오늘 사진에서 해당 회원을 누르고 동의를 확인하세요.'),
    btn(ready?'처음 받은 파일로 다시 설정':'얼굴 인식 설정',()=>importScreen(),ready?'light':'primary'),
    ...(ready?[group(btn('백업 만들기',exportScreen),btn('백업 복원',()=>importScreen(true),'light'))]:[]),
    paragraph('이 기기에만 저장됩니다. 다른 운영진과 자동으로 동기화되지 않습니다.'),wipe);
}
$('manage').onclick=members;$('setup').onclick=()=>importScreen();
function day(){
  $('day').textContent=new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric',weekday:'long',timeZone:'Asia/Seoul'}).format(new Date());
}
day();document.addEventListener('visibilitychange',day);
async function start(){
  render();
  try{
    const g=await V.loadVault();if(g)gallery=g;
    ready=!!g&&await P.hasAssets();
  }catch(e){$('status').textContent=e.message}
  finally{loading=false;render()}
  if('serviceWorker' in navigator){
    try{
      await navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'});
      await navigator.serviceWorker.ready;$('offline').textContent='오프라인 실행 준비 완료';
    }catch{$('offline').textContent='다시 열 때 인터넷 연결이 필요합니다.'}
  }
}
start();
