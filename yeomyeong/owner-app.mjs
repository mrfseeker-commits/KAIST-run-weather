import {ownerUI} from './owner-ui.mjs?v=ym15';
import {checkRelease} from './gate.mjs?v=ym15';
import {describeChanges} from './preview.mjs?v=ym14';
import * as Recovery from './owner-recovery.mjs';
import * as V from './vault.mjs?v=ym10';
import * as P from './pack.mjs?v=ym14';
import {detectFaces,matchFaces} from './core.mjs';
import {loginCafe,callCafe} from './cafe-auth.mjs';
import * as Drive from './drive.mjs?v=ym14';
import {reconcile} from './sync.mjs?v=ym14';
import {sameGallery} from './merge.mjs?v=ym14';
import {createAlbum} from './album.mjs';
const $=id=>document.getElementById(id), sheet=$('sheet'), panel=$('panel'), image=$('frame'), manual=$('manual');
let gallery=V.createGallery(),ready=false,faces=[],extras=[],busy=false,engine,timeout,copying=false,selected=false,loading=true;
const album=createAlbum({onChange:render,notice});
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
async function save(next){
  if(applying)throw Error('동기화 자료를 반영 중입니다. 잠시 후 다시 저장해 주세요.');
  const before=gallery,prepared=await next;
  if((link||linkError)&&(gallery.migrated||link?.base?.migrated||!link?.base||migrationHold))
    throw Error('v2 전환 점검이 끝난 뒤 회원 자료를 저장할 수 있습니다. 내 기기 동기화를 확인하세요.');
  if(applying||before!==gallery)throw Error('자료가 변경되었습니다. 다시 저장해 주세요.');
  gallery=await V.saveVault(prepared);render();
  if(link){syncMessage('기기에 저장됨 · 동기화 대기');scheduleSync(1800)}
}
function badge(){
  $('badge').textContent=ready?'얼굴 등록 '+countFaces()+'명 · 회원 '+gallery.choices.length+'명':'훈련 후기와 참가자 명단 만들기';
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
  album.render({selected,blocked:busy||loading});
  $('pickLabel').textContent=selected?'인식 사진 바꾸기':'앨범에서 사진 선택';
  $('reviewCafe').disabled=busy||loading||album.pending;
  $('backgroundEdit').disabled=busy||loading||!selected||album.pending;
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
  $('reset').disabled=!(selected||n||manual.value||storyMode!=='auto')||busy;
  for(const id of ['pick','manage','add','setup','manual'])$(id).disabled=busy||loading;
  if(album.pending)$('pick').disabled=true;
  $('warn').textContent=missing?'미확인 '+missing+'명은 복사에서 빠집니다. 게시하려면 이름을 입력하거나 오늘 제외를 선택하세요.':faces.length?'이름과 촬영자 참석 여부를 확인하세요.':'';
  renderPost();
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
      paragraph('얼굴 특징값을 저장합니다. '+(link?'개인 드라이브에도 암호화해 반영합니다. ':'')+'공유 기기가 있으면 운영진에게 인식용 특징값도 전달됩니다. 다른 날 밝게 찍힌 사진을 3~5장 정도 모아 두세요.','info'),agree,
      action('확인하고 저장',async()=>{
        if(!agree.firstChild.checked)throw Error('등록 동의와 이름을 확인해 주세요.');
        await save(V.addSample(gallery,n,f.vec));set(n);notice(n+' 회원의 등록 자료를 저장했습니다.');
      }),btn('이전',()=>edit(i),'light'));
    },'light'),
    group(btn('이름 지우기',()=>set(''),'light'),btn('오늘 제외',()=>{f.name='';f.skip=true;sheet.close();render()},'danger')));
}
function clearToday(){
  storyMode='auto';applyStoryDefault();
  faces=[];extras=[];manual.value='';selected=false;image.width=1;image.height=1;$('thumb').width=1;$('thumb').height=1;$('status').textContent='';
  backgroundText='';album.reset();
}
$('reset').onclick=()=>confirmChange('오늘 명단 초기화','사진과 명단을 지우고 후기를 기본 문구로 되돌립니다. 등록한 회원 정보는 유지됩니다.',()=>{clearToday();sheet.close()},'초기화');
async function copyPart(part){
  const post=currentPost(),value=post[part];
  if(!value||copying)return;
  const label={title:'제목',body:'본문',roster:'명단',all:'후기 전체'}[part];
  copying=true;renderPost();
  try{
    await navigator.clipboard.writeText(value);
    notice(label+' 복사 완료'+(part==='all'||part==='body'?' · 사진은 카페에서 첨부하세요.':''));
  }catch{
    const area=el('textarea');area.value=value;area.readOnly=true;area.rows=6;
    view(label+' 복사',paragraph('내용을 길게 눌러 복사하세요.'),area);
    area.focus();area.select();area.setSelectionRange(0,value.length);
    try{if(document.execCommand('copy')){sheet.close();notice(label+' 복사 완료')}}catch{}
  }finally{copying=false;renderPost()}
}
function requestCopy(part){
  if(part==='title'){copyPart(part);return}
  if(!names().length||busy)return;
  if(manual.value.trim()){notice('입력 중인 이름을 먼저 추가하거나 지워 주세요.');manual.focus();return}
  if(part!=='roster'&&$('temp').value.trim()&&readDegrees($('temp').value)===null){
    notice('기온을 숫자로 수정하거나 비워 주세요.');$('temp').focus();return;
  }
  const left=faces.filter(f=>!f.skip&&!f.name).length;
  if(left)view('확인할 얼굴이 '+left+'명 있어요',paragraph('이름이 있는 '+names().length+'명만 복사됩니다.','info'),
    btn('첫 번째 미확인 얼굴 보기',()=>edit(faces.findIndex(f=>!f.skip&&!f.name))),
    btn('현재 명단으로 복사',()=>{sheet.close();copyPart(part)},'primary'));
  else copyPart(part);
}
for(const [id,part] of [['copyTitle','title'],['copyBody','body'],['copyRoster','roster'],['copy','all']]){
  $(id).onclick=()=>requestCopy(part);
}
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
    const thumb=$('thumb'),ratio=160/Math.max(image.width,image.height);
    thumb.width=Math.max(1,Math.round(image.width*ratio));thumb.height=Math.max(1,Math.round(image.height*ratio));
    thumb.getContext('2d').drawImage(image,0,0,thumb.width,thumb.height);
    selected=true;faces=[];done=true;
  }catch{notice('사진을 열 수 없습니다. JPG 또는 PNG 사진을 선택해 주세요.');$('status').textContent=''}
  finally{busy=false;render()}
  if(done)await analyze();
}
$('pick').onclick=()=>$('library').click();
$('library').onchange=e=>{
  const file=e.target.files[0];e.target.value='';
  if(!file)return;
  if(faces.length||album.photos().length)confirmChange('인식 사진 바꾸기','새 사진으로 얼굴을 다시 분석합니다. 보조 사진과 직접 추가한 이름은 남습니다.',()=>{sheet.close();choose(file)},'사진 바꾸기');
  else choose(file);
};
// Transfer a clean rendering of the main photo only. Pins, metadata, gallery,
// attendance, the draft and additional images never enter this share payload.
let backgroundText='';
function backgroundPrompt(scene){
  const place=scene.trim();
  if(!place)return '';
  return [
    '첨부한 단체사진을 다음 장면에서 다 함께 기념사진을 찍은 것처럼 자연스럽게 만들어 주세요.',
    '“'+place+'”',
    '인원수와 구도, 각자의 얼굴 생김새와 표정, 머리 모양, 체형, 자세는 원본 그대로 유지해 주세요. 얼굴을 미화하거나 이목구비를 바꾸지 마세요.',
    '옷차림과 모자, 안경, 신발 등 착용한 물건은 색상과 디자인, 무늬, 로고까지 그대로 유지해 주세요.',
    '인물을 오려 붙인 느낌이 들지 않도록 주변 빛이 얼굴과 옷에도 자연스럽게 비치게 해 주세요. 머리카락과 옷 가장자리가 배경과 어우러지도록 하고, 전체 색감과 원근감, 발밑 그림자를 장면에 맞춰 주세요.'
  ].join('\n');
}
function backgroundScreen(){
  if(!selected||busy||album.pending)return;
  const top=el('div','','sceneTop'),sample=el('canvas');
  sample.width=$('thumb').width;sample.height=$('thumb').height;
  sample.getContext('2d').drawImage($('thumb'),0,0);
  top.append(sample,paragraph('인식용 단체사진만 준비합니다. 사진 속 분들의 외부 공유 동의를 확인한 뒤 직접 공유해 주세요.'));
  const label=el('label','원하는 배경');label.htmlFor='scene';
  const scene=el('textarea','','sceneText');scene.id='scene';scene.rows=2;scene.maxLength=600;scene.autocomplete='off';
  scene.placeholder='예) 갑천 위로 새해 첫 해가 떠오르는 아침';scene.value=backgroundText;
  const presets=el('div','','chips');
  for(const [name,text] of [
    ['해돋이','갑천 수면에 새해 첫 해가 길게 비치는 겨울 아침'],
    ['설산','눈 덮인 알프스 산맥과 맑은 하늘이 보이는 전망대'],
    ['몽골 초원','드넓은 몽골 초원과 멀리 하얀 게르가 보이는 풍경'],
    ['오로라','눈 쌓인 핀란드 숲 위로 초록빛 오로라가 펼쳐진 밤']
  ])presets.append(btn(name,()=>{scene.value=text;update()},'light small'));
  const details=el('details','','promptDetails'),prompt=el('textarea');
  prompt.readOnly=true;prompt.rows=7;prompt.setAttribute('aria-label','배경 편집 프롬프트');
  details.append(el('summary','프롬프트 미리보기'),prompt);
  const status=paragraph('','sceneStatus');status.setAttribute('role','status');
  let file=null,sending=false;
  const share=btn('사진과 프롬프트 공유',async()=>{
    if(sending||!file||!prompt.value)return;
    sending=true;share.disabled=true;
    try{
      await navigator.share({files:[file],text:prompt.value});
      status.textContent='공유한 앱에 문구가 빠졌다면 프롬프트를 복사해 붙여 넣으세요.';
    }catch(e){
      status.textContent=e.name==='AbortError'?'공유를 취소했습니다.':'사진을 저장하고 프롬프트를 복사해 ChatGPT에 직접 첨부하세요.';
    }finally{sending=false;share.disabled=!file||!prompt.value}
  },'primary');
  share.hidden=true;
  const copyPrompt=btn('프롬프트 복사',async()=>{
    if(!prompt.value)return;
    try{await navigator.clipboard.writeText(prompt.value);status.textContent='프롬프트를 복사했습니다. ChatGPT에 사진과 함께 붙여 넣으세요.'}
    catch{details.open=true;prompt.focus();prompt.select();status.textContent='선택한 프롬프트를 직접 복사하세요.'}
  });
  const savePhoto=btn('사진 저장',()=>{
    if(!file)return;
    const a=el('a');a.href=URL.createObjectURL(file);a.download=file.name;document.body.append(a);
    a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    status.textContent='다운로드한 '+file.name+' 파일을 ChatGPT에 첨부하세요.';
  },'light');
  savePhoto.disabled=true;
  const controls=group(copyPrompt,savePhoto);controls.classList.add('sceneButtons');
  const open=el('a','ChatGPT 열기 ↗','cafeLink');open.href='https://chatgpt.com/';open.target='_blank';open.rel='noopener noreferrer';
  const how=paragraph('사진을 저장하고 프롬프트를 복사한 뒤 ChatGPT에 함께 넣으세요. 링크만 열어서는 사진이 전송되지 않습니다.','sceneInfo');
  const add=btn('편집본을 보조 사진으로 추가',()=>{sheet.close();$('addPhotos').click()},'light sceneAdd');
  if(album.photos().length>=4){add.disabled=true;add.textContent='보조 사진이 가득 찼습니다 · 4장'}
  function update(){
    backgroundText=scene.value;prompt.value=backgroundPrompt(backgroundText);
    copyPrompt.disabled=!prompt.value;share.disabled=sending||!file||!prompt.value;
    status.textContent='';
  }
  scene.oninput=update;update();
  view('ChatGPT 배경 편집 준비',top,label,scene,presets,details,share,controls,status,how,open,
    paragraph('편집본을 저장한 뒤 이 화면으로 돌아오세요. 각자의 모습이 잘 살아 있고 배경과 자연스럽게 어울리는지 확인한 뒤 추가하세요.','sceneInfo'),add);
  // Encode before the tap. Some browsers require the share call in the same gesture.
  image.toBlob(blob=>{
    if(!scene.isConnected)return;
    if(!blob||blob.type!=='image/png'){
      status.textContent='사진을 준비할 수 없습니다. 앨범의 원본을 직접 첨부하세요.';return;
    }
    file=new File([blob],'Yeomyeong_Group.png',{type:blob.type});
    savePhoto.disabled=false;
    try{
      if(navigator.share&&navigator.canShare?.({files:[file],text:'배경 편집'})){
        share.hidden=false;share.disabled=!prompt.value;
        how.textContent='공유 목록에서 ChatGPT를 선택하세요. 목록에 없거나 문구가 빠지면 사진 저장과 프롬프트 복사를 이용하세요.';
      }
    }catch{}
  },'image/png');
}
$('backgroundEdit').onclick=backgroundScreen;
function importScreen(backup=false){
  if(link||linkError){
    view('회원 자료 교체',paragraph('먼저 이 기기의 동기화 연결을 해제해 주세요. 복원한 자료가 다른 기기에 섞이는 것을 방지합니다.','info'),btn('내 기기 동기화',syncScreen));return;
  }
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
      await Drive.assertLinkCurrent();
      next=await V.withoutDeleted(next,gallery.history);
      gallery=await V.saveVault(next);ready=await P.hasAssets();
      code.value='';sheet.close();
      for(const f of faces)if(!f.manual&&!f.skip)f.name='';
      render();notice('회원 '+gallery.choices.length+'명 · 얼굴 등록 '+countFaces()+'명');
      if(ready&&selected&&!faces.length)await analyze();
    }finally{b.textContent=before}
  });
  view(backup?'회원 백업 복원':'얼굴 인식 설정',
    paragraph(backup?'본인이 보관한 최신 백업을 선택하세요. 복원하면 이 기기의 회원 자료를 모두 교체합니다.':'최고관리자용 Yeomyeong_Setup.bin 파일을 선택하세요. 사진이나 회원 자료를 서버로 보내지 않습니다.','info'),
    file,code,...(backup?[]:[codeSelect]),show,...(hasData?[replace]:[]),apply,
    paragraph('최고관리자 본인의 브라우저에서만 설정하세요. 등록과 백업 복원만으로는 개인 Drive에 연결되지 않습니다. 같은 프로필을 여는 사람은 저장된 회원 자료를 사용할 수 있습니다.'));
}
async function showRecovery(slot='previous'){
  const record=await Recovery.loadRecovery(slot);
  if(!record&&slot==='approval')throw Error('이 기기에 승인 전 백업이 없습니다.');
  if(!record)throw Error(slot==='migration'?'이 기기에 v2 전환 백업이 없습니다.':'이 기기에 동기화 직전 백업이 없습니다.');
  const safe=await V.withoutDeleted(record.gallery,gallery.history);
  exportScreen(safe,record.at,slot);
}
function exportScreen(source=null,at=null,slot='previous'){

  const pass=field('백업 비밀번호 8자 이상','','password'),pass2=field('비밀번호 확인','','password');
  view(slot==='approval'?'일괄 승인 전 백업 내보내기':slot==='migration'?'v2 전환 전 백업 내보내기':at?'동기화 직전 백업 내보내기':'회원 자료 내보내기',
    paragraph(at?new Date(at).toLocaleString('ko-KR')+' · '+source.members.length+'명. 이후 삭제한 회원과 표본은 제외합니다. 내려받은 파일은 연결 해제 후 회원 관리에서 복원할 수 있습니다.':'회원과 얼굴 자료, 삭제 이력이 포함됩니다. 필요한 경우에만 안전하게 전달하세요.','info'),pass,pass2,
    action('암호화 백업 다운로드',async()=>{
      if(pass.value!==pass2.value)throw Error('두 비밀번호가 다릅니다.');
      const current=gallery;
      const snapshot=at?await V.withoutDeleted(source,current.history):current;
      const bytes=await V.exportBackup(snapshot,pass.value);
      await V.assertVaultCurrent();
      if(applying||current!==gallery)throw Error('파일 생성 중 명단이 바뀌었습니다. 다시 내려받아 주세요.');
      const a=el('a');a.download=(slot==='approval'?'Yeomyeong_PreApproval_':slot==='migration'?'Yeomyeong_PreV2_':at?'Yeomyeong_PreSync_':'Yeomyeong_Backup_')+new Date().toISOString().slice(0,10)+'.bin';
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
    row.append(el('span',text),btn('삭제',()=>confirmChange('얼굴 자료 삭제',name+' 회원의 '+text+'을 지웁니다.'+deletionNote(),async()=>{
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
  ...rows,btn('회원 삭제',()=>confirmChange('회원 삭제',name+' 회원의 이름과 얼굴 자료를 지웁니다.'+deletionNote(),async()=>{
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
  const wipe=btn('이 기기의 자료 삭제',()=>confirmChange('기기 자료 삭제','동기화 연결과 재연결 이력, 승인 전 백업과 자동 백업, 관리자 인증, 이 기기의 회원 자료, 인식 파일, 오늘 명단을 지웁니다. Drive 사본은 유지됩니다. 동기화 전인 변경 내용은 사라집니다.',async()=>{
    await unlink();
    await Drive.wipeHistory();await Recovery.clearRecovery();
    await V.wipeVault();gallery=V.createGallery();ready=false;clearToday();
    await P.eraseAssets();await office.clearSession();sheet.close();location.reload();
  }),'text');
  view('회원 관리',stat,...(ready||link||linkError?[btn('내 기기 동기화',syncScreen,'light')]:[]),bar,chips,
    paragraph('신입은 이름만 먼저 저장해도 됩니다. 얼굴 등록은 오늘 사진에서 해당 회원을 누르고 동의를 확인하세요.'),
    btn(ready?'처음 받은 파일로 다시 설정':'얼굴 인식 설정',()=>importScreen(),ready?'light':'primary'),
    ...(ready?[group(btn('백업 만들기',()=>exportScreen()),btn('백업 복원',()=>importScreen(true),'light')),action('동기화 직전 백업 내보내기',()=>showRecovery(),'light'),action('v2 전환 전 백업 내보내기',()=>showRecovery('migration'),'light')]:[]),
    paragraph('운영진에게 개인 연결 파일이나 회원 백업을 전달하지 마세요. 운영진 관리에서 일회용 초대를 발급하세요.'),wipe);
}
$('manage').onclick=members;$('setup').onclick=()=>importScreen();
let link=null,linkError='',knownRev='',syncJob=null,applying=false,syncTimer,migrationHold=false,migrationRetry=false;
let syncText='이 기기는 연결되지 않았습니다.',syncProblem=false;
const deletionNote=()=>link?' 동기화하면 Drive와 연결한 다른 기기에서도 삭제됩니다. 이전 버전이나 별도 백업에는 남을 수 있습니다.':' 별도 백업과 다른 기기에는 남습니다.';
function syncMessage(msg,problem=false){
  syncText=msg;syncProblem=problem;
  const b=$('syncStatus');
  b.hidden=!link&&!linkError;b.classList.toggle('issue',problem);
  b.textContent=problem?'동기화 확인 필요 ›':msg+' ›';
  const status=panel.querySelector('[data-sync]');
  if(status){status.textContent=msg;status.className=problem?'error':'info'}
}
const exclusive=fn=>navigator.locks?navigator.locks.request('ym-personal-sync',fn):fn();
async function unlink(){
  if(syncJob)throw Error('동기화가 끝난 뒤 다시 시도해 주세요.');
  clearTimeout(syncTimer);
  await exclusive(async()=>{
    await Drive.clearLink(link);
    link=null;knownRev='';linkError='';migrationHold=false;migrationRetry=false;
    syncMessage('이 기기는 연결되지 않았습니다.');
  });
}
function scheduleSync(ms=350){
  if(!link||!ready)return;
  clearTimeout(syncTimer);
  syncTimer=setTimeout(()=>runSync().catch(()=>{}),ms);
}
function reviewPlan(plan,reconnecting){
  // Only plain text is inserted. The file is never sent to the preview.
  const content=paragraph(describeChanges(plan.local,plan.remote,plan.merged,
    {reconnecting,receive:plan.preferRemote}),'info');
  content.style.whiteSpace='pre-wrap';content.style.overflowWrap='anywhere';
  const warning=paragraph(plan.upgrading?'재연결할 세 명단이 일치합니다. 승인하면 이 기기에 전환 백업을 만들고 이전 형식의 자료를 v2로 저장합니다.':'과거 삭제 기록이 없는 이전 버전은 추가와 복원을 구별할 수 없습니다. 의심되는 항목이 있으면 취소하세요. 변경 전 명단은 이 기기에 한 건만 암호화해 보관합니다.');
  return new Promise(resolve=>{
    let done=false;
    const finish=accepted=>{
      if(done)return;
      done=true;approve.disabled=cancel.disabled=true;
      sheet.oncancel=e=>e.preventDefault();
      resolve(accepted);
    };
    const cancel=btn('취소',()=>finish(false),'light');
    const approve=btn('확인 후 적용',()=>finish(true),'primary');
    sheet.oncancel=e=>{e.preventDefault();finish(false)};
    view('동기화 미리보기',content,warning,group(cancel,approve));
  });
}
function runSync(candidate=link,preferRemote=false,full=false){
  if(syncJob)return syncJob;
  if(!candidate||!ready)return Promise.reject(Error('먼저 이 기기에서 얼굴 인식을 설정하세요.'));
  clearTimeout(syncTimer);
  syncMessage('Drive와 동기화 중…');
  syncJob=exclusive(async()=>{
    await Drive.assertLinkCurrent();
    await V.assertVaultCurrent();
    const local=gallery,connecting=!link;
    let saved=false;
    const checkpoint=async()=>{
      if(!saved){
        await Recovery.saveRecovery(local);saved=true;
      }
      await Drive.assertLinkCurrent();await V.assertVaultCurrent();
      if(local!==gallery)throw Object.assign(Error('자료가 변경되었습니다.'),{code:'stale'});
    };
    // A competing upgrade can schedule one new full comparison. Never
    // retry a write against an unverified revision or infer a deletion.
    const transition=async(remote,rev)=>{
      migrationHold=true;applying=true;
      const halt=msg=>{throw Error('v2 전환 보류 · '+msg)};
      const race=()=>{throw Object.assign(Error('v2 전환 대기 · 다른 기기의 저장 결과를 다시 확인해 주세요.'),{code:'migrationRace'})};
      const current=async()=>{
        if(local!==gallery||link!==(connecting?null:candidate))halt('기기 자료가 바뀌었습니다. 새로고침해 주세요.');
        await Drive.assertLinkCurrent();await V.assertVaultCurrent();
      };
      await current();
      syncMessage('v2 점검 중 · 캐시 및 명단 비교');
      if(!await checkRelease())halt('최신 캐시를 확인할 수 없습니다. 인터넷 연결 후 앱을 다시 열어 주세요.');
      if(remote.migrated&&!candidate.base.migrated)
        halt('Drive가 이전 형식으로 돌아갔습니다. 원격 버전을 확인하세요.');
      if(!sameGallery(local,candidate.base)||!sameGallery(local,remote))
        halt('기기·Drive·기준본이 다릅니다. 자동으로 합치지 않았습니다. 양쪽 자료를 백업하고 확인하세요.');
      // pack and revalidate without the transient v1 source flag.
      const target=V.gallery(V.pack(local));
      await V.assertLive(target);
      if(!sameGallery(local,target))halt('전환할 자료를 확인할 수 없습니다.');
      await current();
      syncMessage('v2 점검 중 · 암호화 백업 검증');
      await Recovery.saveRecovery(local,'migration');
      const backup=await Recovery.loadRecovery('migration');
      if(!backup||!sameGallery(backup.gallery,local))halt('백업이 일치하지 않습니다.');
      saved=true;
      const second=await Drive.download(candidate,'');
      if(remote.migrated&&second.remote&&!second.remote.migrated&&rev!==second.rev&&
         sameGallery(backup.gallery,second.remote))race();
      if(!second.remote||rev!==second.rev||!!second.remote.migrated!==!!remote.migrated||
         !sameGallery(backup.gallery,second.remote))halt('점검 중 Drive가 바뀌었습니다. 다음 확인 때 다시 시도합니다.');
      await current();
      if(remote.migrated){
        syncMessage('v2 전환 중 · Drive 저장 및 재확인');
        try{rev=await Drive.upload(candidate,rev,target)}
        catch(e){
          if(e.code==='conflict')race();
          throw e;
        }
        // A failed acknowledgement never licenses a second blind write.
        const check=await Drive.download(candidate,'');
        if(!check.remote||check.remote.migrated||check.rev!==rev||!sameGallery(target,check.remote))
          halt('Drive 저장 결과를 확인하지 못해 기기 원본을 유지했습니다.');
      }
      await current();
      return {merged:target,rev,transitioned:true};
    };
    const result=await reconcile({
      transition,
      connecting,review:plan=>reviewPlan(plan,!!candidate.reconnecting),
      link:candidate,local,known:full?'':knownRev,preferRemote,stillCurrent:()=>local===gallery,
      cloud:{download:Drive.download,upload:async(...args)=>{
        await Drive.assertLinkCurrent();
        await V.assertVaultCurrent();
        if(local!==gallery)throw Object.assign(Error('새 변경을 확인하고 있습니다.'),{code:'stale'});
        applying=true;
        await checkpoint();
        return Drive.upload(...args);
      }}
    });
    applying=true;
    if(local!==gallery)throw Object.assign(Error('새 변경을 확인하고 있습니다.'),{code:'stale'});
    await Drive.assertLinkCurrent();
    await V.assertVaultCurrent();
    const {merged,rev}=result;
    const changed=!sameGallery(merged,local);
    if(changed||local.migrated){
      // Never rewrite the in-progress attendance draft or the names chosen in it.
      await checkpoint();
      gallery=await V.saveVault(merged);
      badge();quick();
      if(!sheet.open)notice('회원 자료를 갱신했습니다. 작성 중인 명단은 그대로 유지했습니다.');
    }
    if(!link||candidate.base?.migrated||!sameGallery(merged,candidate.base)){
      const next={auth:candidate.auth,key:candidate.key,base:merged};
      await Drive.saveLink(next);link=next;
    }
    if(result.transitioned){
      const disk=await V.loadVault(true),stored=await Drive.loadLink(true);
      if(!disk||disk.migrated||!stored?.base||stored.base.migrated||
         !sameGallery(disk,merged)||!sameGallery(stored.base,merged))
        throw Error('v2 저장 결과 확인이 필요합니다. 전환 백업은 유지됩니다.');
    }
    migrationHold=false;migrationRetry=false;
    knownRev=rev;
    const time=new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
    syncMessage((result.transitioned?'v2 전환·검증 완료 · ':'동기화 완료 · ')+time);
  }).catch(e=>{
    if(e.code==='stale'&&link){syncMessage('새 변경 반영 대기');scheduleSync(800)}
    else if(e.code==='migrationRace'&&link&&!migrationRetry){
      migrationRetry=true;syncMessage('다른 기기의 전환 결과 확인 대기');scheduleSync(1500);
    }
    else syncMessage(/[가-힣]/.test(e.message)?e.message:'연결하지 못했습니다. 다시 시도해 주세요.',true);
    throw Error(syncText);
  }).then(()=>{setTimeout(()=>office.afterSync(),0)}).finally(()=>{syncJob=null;applying=false});
  return syncJob;
}
function syncScreen(){
  const stat=paragraph(syncText,syncProblem?'error':'info');stat.dataset.sync='true';stat.setAttribute('role','status');
  const about=paragraph('회원 ID, 이름, 얼굴 특징값과 삭제 이력을 기기에서 암호화해 비공개 Google Drive에 저장합니다. 원본 사진, 오늘의 참석자 명단, 후기, 로그인 정보는 동기화하지 않습니다.');
  const back=btn('회원 관리',members,'light');
  if(link||linkError){
    const remove=btn('이 기기 연결 해제',()=>confirmChange('동기화 연결 해제','연결 키와 인증 정보는 지웁니다. 같은 연결 파일로 다시 비교할 수 있도록 암호화한 기준본은 기기에 남습니다. 기기와 Drive의 명단은 유지됩니다. 아직 동기화하지 못한 변경은 이 기기에만 남습니다.',async()=>{
      await unlink();members();notice('이 기기의 연결을 해제했습니다.');
    },'연결 해제'),'danger');
    const run=action('지금 동기화',async()=>{
      await runSync(link,false,true);syncScreen();
    });
    view('내 기기 동기화',stat,paragraph('회원 '+gallery.choices.length+'명 · 얼굴 등록 '+countFaces()+'명'),
      ...(link?[run]:[]),paragraph('이전 형식은 기기·Drive·기준본이 모두 일치해야 자동 전환합니다. 전환 전 백업은 회원 관리에서 내보낼 수 있습니다. 앱을 열거나 화면으로 돌아올 때, 회원 자료를 저장한 뒤, 사용 중 5분마다 확인합니다. 앱을 닫기 전에 완료 표시를 확인하세요.'),about,
      paragraph('두 기기에서 수정과 삭제가 겹치면 자동으로 합치지 않습니다. 각 기기에서 먼저 백업한 뒤 충돌한 이름이나 얼굴 자료를 맞추고 다시 시도하세요.'),remove,back);
    return;
  }
  const file=field('개인 연결 파일 선택','','file');
  file.accept='.txt,text/plain';
  const choice=el('select');choice.setAttribute('aria-label','처음 연결할 때');
  choice.append(new Option('기존 자료와 합치기','merge'),new Option('새 기기 · Drive 자료로 교체','receive'));
  const replace=checkLabel('이 기기의 회원 자료를 Drive 자료로 교체합니다.');
  replace.hidden=true;choice.onchange=()=>{replace.hidden=choice.value!=='receive';replace.firstChild.checked=false};
  view('내 기기 동기화',about,paragraph('본인 기기끼리 연결할 때만 Yeomyeong_Sync.txt를 선택하세요. 이 파일로 회원 자료를 읽고 수정·삭제할 수 있습니다. 운영진에게 전달하지 마세요.','info'),
    file,choice,paragraph('교체를 선택하면 기기에만 있는 변경을 잃을 수 있습니다. 처음 받은 뒤에는 두 방식 모두 양방향으로 동기화합니다. 다음 화면에서 변경 내역을 확인하세요.'),
    replace,action('동기화 연결',async b=>{
      const f=file.files[0],receive=choice.value==='receive';
      if(!f||f.size>200)throw Error('개인 연결 파일을 선택하세요.');
      if(receive&&!replace.firstChild.checked)throw Error('이 기기 자료의 교체 여부를 확인하세요.');
      b.textContent='연결 중…';
      try{
        const candidate=await Drive.reconnect(await Drive.pair(await f.text()));
        file.value='';
        try{await runSync(candidate,receive,true)}
        finally{syncScreen()}
      }finally{b.textContent='동기화 연결'}
    }),back);
}
$('syncStatus').onclick=syncScreen;
window.addEventListener('online',()=>scheduleSync());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleSync()});
setInterval(()=>{if(!document.hidden)scheduleSync()},300000);
// The forecast homepage moves on to tomorrow at 07:00. A training recap stays on its Korean calendar date.
function koreaDate(now=Date.now()){
  return new Date(now+9*3600000).toISOString().slice(0,10);
}
function datePrefix(iso){
  const d=new Date(iso+'T00:00:00Z');
  return (d.getUTCMonth()+1)+'/'+d.getUTCDate()+'('+'일월화수목금토'[d.getUTCDay()]+')';
}
function trainingFor(data,iso){
  const item=Array.isArray(data?.schedule)?data.schedule.find(d=>d?.date===iso):null;
  const title=typeof item?.training==='string'?item.training.trim().replace(/\s+/g,' ').replace(
    /\b(\d+)\s*m\s*[x×]\s*(\d+)\s*sets?\b/gi,(_,meters,n)=>Number(meters).toLocaleString('ko-KR')+'m × '+n+'세트'):'';
  const path=item?.image_path;
  return {title:title?datePrefix(iso)+' '+title:'',image:!title&&typeof path==='string'&&/^assets\/training\/current\/[a-z]+\.webp$/.test(path)?path:''};
}
function weatherFor(data,iso){
  const k=iso.replaceAll('-',''),same=data?.forecasts?.[k];
  const rows=same?.target_date===k?same.rows:data?.target_date===k?data.rows:null;
  const degrees={},skies={};
  // Keep the same precipitation precedence as the running site's KMA display.
  const rain=['','비','진눈깨비','눈','소나기','빗방울','진눈깨비','눈날림'];
  const clouds={Clear:'맑음',Cloudy:'구름 많음',Overcast:'흐림'};
  if(Array.isArray(rows))for(const r of rows){
    if(!/^0[4-8]:00$/.test(r?.time))continue;
    if(Number.isFinite(r.temp)&&Math.abs(r.temp)<=60)degrees[r.time]=r.temp;
    const condition=Number.isInteger(r.pty)&&r.pty>0?rain[r.pty]:Object.hasOwn(clouds,r.sky)?clouds[r.sky]:'';
    if(condition)skies[r.time]=condition;
  }
  return {degrees,skies};
}
function readDegrees(raw){
  const text=raw.normalize('NFKC').trim().replace(/−/g,'-').replace(/\s*(?:°\s*c?|도)$/i,'').trim().replace(',','.');
  return /^[+-]?\d{1,2}(?:\.\d{1,2})?$/.test(text)&&Math.abs(Number(text))<=60?Number(text):null;
}
function composeReview(rawTitle,rawTemp,tempAt,list,format,condition='',skyAt=tempAt,story=''){
  const title=rawTitle.trim().replace(/\s+/g,' ');
  const temperature=readDegrees(rawTemp);
  const source=at=>at==='manual'?'':' ('+at.slice(0,2)+'시 예보)';
  const skyText=condition?'날씨 '+condition+(temperature===null||skyAt!==tempAt?source(skyAt):''):'';
  const tempText=temperature===null?'':'기온 '+temperature+'℃'+source(tempAt);
  const weather=[skyText,tempText].filter(Boolean).join(' · ');
  const count=list.length?'참가자 '+list.length+'명':'';
  const line=list.map((a,i)=>(!i?'':format==='comma'?', ':format==='plain'||i%5?' ':'\n')+a).join('');
  const participants=[count,line].filter(Boolean).join('\n');
  const body=[weather,participants,story.trim()].filter(Boolean).join('\n\n');
  const all=[title,body].filter(Boolean).join('\n\n');
  return {title,weather,count,line,roster:format==='count'?participants:line,body,all};
}
// Only the public schedule and forecasts may enter this cache. Never store the user's draft or names here.
const publicDayKey='ym-review-public-defaults-1';
const training=$('training'),temp=$('temp'),sky=$('sky'),hour=$('hour');
let tempSource='manual',skySource='manual';
let postDay=koreaDate(),snapshot={day:postDay,training:null,degrees:{},skies:{}},requestID=0,lastLoad=0;
let editedTitle=false,fetching=false,savedTitle=false,savedWeather=false;
// Original one-liners. Only the current title and Korean calendar date select a suggestion.
const runningTips={
  long:[
    '긴 거리를 달릴 땐 첫 5km를 조금 아쉽다 싶을 만큼 여유 있게 출발해요.',
    '장거리 훈련 전에는 코스에서 물을 마실 곳부터 짚어 봐요.',
    '반환점을 돌 때 어깨에 힘이 들어가 있진 않은지 살펴봐요.',
    '긴 코스는 다리 하나, 굽이 하나씩 나눠서 달려 봐요.',
    '장거리 훈련에선 마지막까지 대화를 나눌 여유를 남겨 봐요.',
    '오늘 어느 지점부터 다리가 무거워졌는지 훈련 일지에 적어 봐요.',
    '장거리 훈련은 대회 날 쓸 보급 방법을 미리 맞춰 볼 기회예요.',
    '첫 구간과 마지막 구간의 페이스를 나란히 놓고 살펴봐요.'
  ],
  hill:[
    '오르막에선 보폭을 조금 줄이고 발걸음은 가볍게 이어 가요.',
    '언덕에 들어서면 시계 대신 호흡에 맞춰 강도를 조절해요.',
    '오르막에서도 손에 힘을 풀고 팔을 앞뒤로 가볍게 흔들어 봐요.',
    '언덕을 오를 땐 발끝에서 시선을 조금 들어 앞길을 바라봐요.',
    '경사가 가팔라질수록 한 걸음을 조금 더 짧게 디뎌 봐요.',
    '언덕을 넘은 뒤엔 서서히 평지의 리듬을 되찾아 봐요.',
    '언덕 반복주는 첫 번째와 마지막 오르막의 자세를 비교해 봐요.',
    '내리막에서도 발을 몸 앞에 멀리 뻗지 않고 가볍게 디뎌 봐요.'
  ],
  repeats:[
    '인터벌은 마지막 한 세트까지 지킬 수 있는 속도로 시작해요.',
    '회복 구간마다 어깨를 툭 내리고 호흡을 가다듬어 봐요.',
    '첫 세트와 마지막 세트의 기록 차이를 확인해 봐요.',
    '빠르게 달릴 때도 주먹은 가볍게, 팔은 자연스럽게 흔들어요.',
    '반복주를 기록할 땐 세트 사이에 얼마나 쉬었는지도 적어 둬요.',
    '첫 바퀴를 마치면 목표 랩 타임과 한 번 비교해 봐요.',
    '속도를 올릴 땐 보폭을 억지로 늘리지 말고 발걸음에 리듬을 실어 봐요.',
    '다음 세트를 시작하기 전에 턱과 어깨에 힘을 풀어 봐요.'
  ],
  pace:[
    '첫 1km를 지나면 목표 페이스와 실제 페이스를 비교해 봐요.',
    '페이스를 맞출 땐 순간 속도보다 한 구간의 평균을 살펴봐요.',
    '같은 속도에서 초반과 후반의 호흡이 어땠는지 떠올려 봐요.',
    '바람을 마주한 구간에선 호흡을 기준으로 힘을 조절해요.',
    '첫 구간은 여유 있게, 중간 구간은 일정한 리듬으로 달려 봐요.',
    '목표 페이스가 몸에 익었는지 시계를 보기 전에 먼저 짐작해 봐요.',
    '페이스가 흐트러지면 한 번에 만회하려 하지 말고 서서히 맞춰요.',
    '오늘 가장 편하게 리듬을 탔던 구간의 페이스를 기억해 둬요.'
  ],
  easy:[
    '가벼운 조깅은 옆 사람과 한 문장씩 편하게 주고받을 속도로 즐겨요.',
    '조깅을 시작할 때는 가장 느긋한 발걸음으로 몸을 깨워 봐요.',
    '회복주를 마칠 때는 조금 더 뛸 수 있는 여유를 남겨 봐요.',
    '오늘은 발소리에 귀를 기울이며 가볍게 달려 봐요.',
    '편한 조깅 중에 가끔 손을 펴서 어깨까지 힘을 빼 봐요.',
    '가볍게 뛰는 날엔 잠시 시계 화면을 끄고 내 호흡을 들어 봐요.',
    '조깅을 마친 뒤에는 출발할 때와 지금의 몸 상태를 비교해 봐요.',
    '나란히 달릴 땐 서로의 숨소리를 들으며 편한 속도를 찾아봐요.'
  ],
  general:[
    '달리고 나서 오늘 가장 편했던 순간을 한 줄로 남겨 봐요.',
    '첫 걸음은 가볍게, 몸이 풀리는 만큼 천천히 속도를 올려요.',
    '달리는 동안 가끔 손을 펴고 어깨에 힘을 빼 봐요.',
    '오늘의 기록 옆에 몸으로 느낀 힘든 정도도 적어 봐요.',
    '달리기 전 오늘 집중할 한 가지를 정해 봐요.',
    '같은 코스를 달려도 바람과 기온이 어땠는지 함께 적어 둬요.',
    '달리기를 마친 뒤엔 잠시 걸으며 호흡을 가다듬어 봐요.',
    '다음 아침의 출발을 위해 오늘 밤에 운동화를 꺼내 둬요.'
  ]
};
const encouragement=[
  '꾸준함은 내일 다시 운동화 끈을 묶을 여유에서 시작됩니다.',
  '작은 약속을 지킨 아침이 쌓여 나를 믿는 힘이 됩니다.',
  '한 걸음의 크기보다 그 걸음이 향하는 곳이 중요합니다.',
  '기록이 멈춘 날에도 달려온 거리는 쌓입니다.',
  '멀리 가는 사람도 오늘은 한 걸음으로 시작했습니다.',
  '함께 달리는 힘은 누군가 내 보폭에 맞춰 주는 순간에 느껴집니다.',
  '어제의 결심을 오늘의 발자국으로 남겼습니다.',
  '쉬어 가는 하루도 오래 달리는 계획의 일부입니다.',
  '가장 멀리 온 날은 처음 운동화를 신고 문을 나선 날일지도 모릅니다.',
  '혼자라면 길었을 길도 함께 뛰면 이야기가 됩니다.',
  '달리다 만난 오르막도 돌아보면 내가 넘어온 길입니다.',
  '한 사람의 “같이 가요”가 누군가의 다음 출발을 만듭니다.',
  '오늘의 한 바퀴가 내일의 출발선을 조금 더 가깝게 만듭니다.',
  '각자의 속도로 달려도 서로를 응원하는 마음은 나란히 갑니다.',
  '좋은 훈련의 끝에는 다시 달리고 싶은 마음이 남습니다.',
  '결승선의 기쁨은 아무도 보지 않던 아침부터 자라납니다.'
];
const everyday=[
  '오늘 아침 함께 나눈 웃음이 저녁까지 이어지길 바랍니다.',
  '바쁜 하루에도 아침에 올려다본 하늘을 한 번쯤 떠올려 봐요.',
  '운동화 끈을 풀고 나면 이제 가벼운 마음으로 하루를 시작해요.',
  '오늘 만나는 사람에게 우리가 나눈 아침 인사를 먼저 건네 봐요.',
  '출근길에도 오늘 달릴 때처럼 어깨에 힘을 툭 풀어 봐요.',
  '하루가 숨 가쁘게 흘러갈 때도 잠깐, 내 호흡을 찾는 시간을 가져요.',
  '함께 뛴 덕분에 즐거웠다고 오늘 한 사람에게 꼭 전해 봐요.',
  '아침에 나를 위해 낸 시간만큼 오늘 하루 마음에도 여유가 있길 바랍니다.',
  '오늘 하루도 첫 오르막을 만나면 보폭을 조금 줄여 봐요.',
  '아침 공기의 상쾌함이 오늘 하는 일마다 살짝 묻어나길 바랍니다.',
  '해야 할 일이 많을수록 첫 한 걸음처럼 작은 일부터 시작해 봐요.',
  '오늘은 커피 한 모금 마실 때만큼은 시계를 잠시 잊어 봐요.',
  '나란히 달리던 마음으로 곁에 있는 사람의 이야기에 귀 기울여 봐요.',
  '오늘의 작은 즐거움 하나를 저녁에 떠올릴 수 있도록 마음에 담아 봐요.',
  '여명과 함께 연 아침, 남은 하루도 기분 좋은 리듬으로 보내세요.',
  '오늘도 각자의 자리에서 자기 페이스를 지키는 하루가 되길 바랍니다.'
];
function workoutTips(title){
  const t=title.normalize('NFKC').replace(/[\s,]/g,'').toLowerCase();
  if(/업힐|언덕|오르막|힐리핏|hill/.test(t))return runningTips.hill;
  if(/인터벌|반복주|레피티션|파틀렉|변속주|interval|(?:km|m|미터|키로|분)[x×*](?:[2-9]|\d{2,})(?!\d)/.test(t))return runningTips.repeats;
  if(/lsd|장거리|롱런|longrun/.test(t))return runningTips.long;
  if(/지속주|페이스|빌드업|템포|기록측정|타임트라이얼|tt|(?:km|m|미터)[x×*]1(?!\d)/.test(t))return runningTips.pace;
  if(/조깅|회복|이지런|가볍게|jog|easy/.test(t))return runningTips.easy;
  return runningTips.general;
}
function tipChoices(iso,title){
  const day=Date.parse(iso+'T00:00:00Z')/86400000;
  const groups=[workoutTips(title),encouragement,everyday];
  const choices=[],start=Math.floor(day/groups.length),rounds=Math.max(...groups.map(g=>g.length));
  for(let round=0;round<rounds;round++){
    for(let step=0;step<groups.length;step++){
      const group=groups[(day+step)%groups.length];
      if(round<group.length)choices.push(group[(start+round)%group.length]);
    }
  }
  return choices;
}
const story=$('story');
let storyMode=story.value?'written':'auto';
function storyControls(){
  $('omitTip').hidden=storyMode==='written'||!story.value;
  $('nextTip').textContent=!story.value.trim()?'문구 넣기':storyMode==='written'?'문구 보기':'다른 문구';
}
function applyStoryDefault(){
  if(storyMode==='auto')story.value=tipChoices(postDay,training.value)[0];
  storyControls();
}
function storyChanged(mode){
  storyMode=mode;storyControls();$('reset').disabled=false;renderPost();
}
story.oninput=()=>storyChanged('written');
$('omitTip').onclick=()=>{story.value='';storyChanged('written')};
$('nextTip').onclick=()=>{
  const choices=tipChoices(postDay,training.value);
  if(storyMode==='written'&&story.value.trim()){
    // Let the author preview a line before appending it. Never replace their text.
    const options=choices.filter(text=>!story.value.includes(text));
    if(!options.length)return notice('추천 문구가 모두 후기에 들어 있습니다.');
    let index=0;
    const suggestion=paragraph(options[0],'info');
    view('러닝 문구',suggestion,btn('다른 문구',()=>{
      index=(index+1)%options.length;suggestion.textContent=options[index];
    },'light'),action('후기 끝에 추가',()=>{
      const text=story.value+(story.value.endsWith('\n')?'':'\n')+options[index];
      if(text.length>story.maxLength)throw Error('후기는 4,000자까지 작성할 수 있습니다.');
      story.value=text;storyChanged('written');sheet.close();
    }));
    return;
  }
  story.value=choices[(choices.indexOf(story.value)+1)%choices.length];
  storyChanged('picked');
};
function currentPost(){return composeReview(training.value,temp.value,tempSource,names(),$('fmt').value,sky.value,skySource,$('story').value)}
function renderPost(){
  const p=currentPost();
  $('postHeading').textContent=p.title;$('postWeather').textContent=p.weather;
  $('postCount').textContent=p.count;$('out').textContent=p.line;
  $('memoOut').textContent=$('story').value.trim();
  const more=album.photos().length;
  $('photoNote').textContent=selected?(more?'인식 사진 1장 + 보조 사진 '+more+'장 · 총 '+(more+1)+'장':'카페에 직접 올리면 이 사진이 첨부됩니다.'):'앨범에서 사진을 고르면 게시할 때 함께 첨부됩니다.';
  $('thumb').hidden=!selected;
  const blocked=!p.count||busy||copying;
  $('copyTitle').disabled=!p.title||copying;
  $('copyBody').disabled=blocked;$('copyRoster').disabled=blocked;
  $('copy').disabled=blocked||!p.title;
}
function sizeTitle(){
  training.style.height='auto';
  training.style.height=(training.scrollHeight+2)+'px';
}
function updateInfo(){
  const warn=[],changed=postDay!==koreaDate();
  $('day').textContent=new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric',weekday:'long',timeZone:'Asia/Seoul'}).format(new Date(postDay+'T00:00:00Z'));
  $('refreshDraft').disabled=fetching;
  $('refreshDraft').textContent=fetching?'불러오는 중…':changed?'오늘로 변경':'다시 불러오기';
  if(changed)warn.push(datePrefix(postDay)+' 후기 작성 중입니다.');
  if(!fetching&&!training.value.trim())warn.push(snapshot.training?.image?'아래 일정표를 보고 제목을 적어 주세요.':'훈련 제목을 직접 입력해 주세요.');
  if(temp.value.trim()&&readDegrees(temp.value)===null)warn.push('기온은 −60~60 사이의 숫자로 적어 주세요.');
  else if(!fetching&&!temp.value.trim())warn.push('기온을 비우면 후기에서 생략됩니다.');
  if(!fetching&&((savedTitle&&!editedTitle)||(savedWeather&&(tempSource!=='manual'||skySource!=='manual'))))warn.push('이전에 받은 당일 자료를 사용 중입니다.');
  if(sky.value&&temp.value.trim()&&skySource!==tempSource)warn.push(skySource==='manual'?'기온은 예보값입니다.':'날씨는 예보값입니다.');
  $('feedState').textContent=warn.join(' ');
  renderPost();
}
function applySchedule(){
  if(!editedTitle){
    training.value=snapshot.training?.title||'';
    sizeTitle();
  }
  applyStoryDefault();
  const ref=$('trainingImage'),src=snapshot.training?.image;
  ref.hidden=!src;
  if(src&&/^assets\/training\/current\/[a-z]+\.webp$/.test(src)){
    ref.onerror=()=>{ref.hidden=true};ref.src='../'+src+'?date='+postDay;
  }else ref.removeAttribute('src');
}
function applyForecast(){
  if(hour.value!=='manual'){
    const val=snapshot.degrees?.[hour.value];
    temp.value=Number.isFinite(val)?String(val):'';
    sky.value=snapshot.skies?.[hour.value]||'';
    skySource=tempSource=hour.value;
  }
}
function persistentDefaults(){
  try{
    const old=JSON.parse(localStorage.getItem(publicDayKey));
    if(old?.day===postDay&&typeof old.training?.title==='string'&&old.degrees&&typeof old.degrees==='object')return old;
    if(old?.day===postDay&&old.training===null&&old.degrees)return old;
  }catch{}
  return {day:postDay,training:null,degrees:{},skies:{}};
}
async function publicFeed(path){
  const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),8500);
  try{
    const response=await fetch('../'+path,{credentials:'omit',cache:'no-store',signal:ac.signal});
    if(!response.ok)throw Error('unavailable');
    return await response.json();
  }catch{return null}finally{clearTimeout(timer)}
}
async function refreshDefaults(reset=false){
  const id=++requestID,iso=koreaDate();lastLoad=Date.now();fetching=true;
  if(iso!==postDay&&!story.value.trim())storyMode='auto';
  if(reset||iso!==postDay){editedTitle=false;hour.value='06:00'}
  postDay=iso;snapshot=persistentDefaults();savedTitle=!!snapshot.training?.title;savedWeather=!!(Object.keys(snapshot.degrees).length||Object.keys(snapshot.skies||{}).length);
  applySchedule();applyForecast();updateInfo();
  await Promise.all([
    publicFeed('training_schedule.json').then(data=>{
      if(id!==requestID)return;
      if(Array.isArray(data?.schedule)){
        snapshot.training=trainingFor(data,iso);savedTitle=false;
      }
      applySchedule();updateInfo();
    }),
    publicFeed('weather_data.json').then(data=>{
      if(id!==requestID)return;
      const weather=weatherFor(data,iso);
      if(Object.keys(weather.degrees).length||Object.keys(weather.skies).length){
        Object.assign(snapshot,weather);savedWeather=false;
      }
      applyForecast();updateInfo();
    })
  ]);
  if(id!==requestID)return;
  fetching=false;
  try{localStorage.setItem(publicDayKey,JSON.stringify(snapshot))}catch{}
  updateInfo();
}
training.oninput=()=>{editedTitle=true;sizeTitle();applyStoryDefault();updateInfo()};
temp.oninput=()=>{tempSource=hour.value='manual';updateInfo()};
sky.onchange=()=>{skySource=hour.value='manual';updateInfo()};
hour.onchange=()=>{
  if(hour.value==='manual'){
    skySource=tempSource='manual';sky.value=temp.value='';temp.focus();
  }else applyForecast();
  updateInfo();
};
$('refreshDraft').onclick=()=>{
  if(editedTitle||hour.value==='manual'||postDay!==koreaDate()){
    view('오늘 훈련 정보로 변경',paragraph('제목과 날씨, 기온을 오늘의 기본값으로 바꿉니다. 사진과 명단은 유지됩니다.'),
      group(btn('취소',()=>sheet.close(),'light'),btn('기본값 불러오기',()=>{sheet.close();refreshDefaults(true)},'primary')));
  }else refreshDefaults();
};
function checkDay(force=false){
  if(document.hidden)return;
  if(postDay!==koreaDate()){
    if(selected||names().length||editedTitle||manual.value.trim()||(storyMode!=='auto'&&story.value.trim())||hour.value==='manual'||busy)updateInfo();
    else refreshDefaults(true);
  }else if(!fetching&&(force||Date.now()-lastLoad>600000)&&!editedTitle&&hour.value!=='manual'&&!selected&&!names().length)refreshDefaults();
}
window.addEventListener('resize',sizeTitle);
window.addEventListener('online',()=>checkDay(true));
window.addEventListener('pageshow',()=>checkDay());
document.addEventListener('visibilitychange',()=>checkDay());
setInterval(()=>checkDay(),60000);
refreshDefaults();
async function start(){
  render();
  try{
    const g=await V.loadVault();if(g)gallery=g;
    ready=!!g&&await P.hasAssets();
    try{
      link=await Drive.loadLink();
      if(link){
        syncMessage(ready?(gallery.migrated||link.base?.migrated?'v2 자동 점검 대기':'동기화 준비 중…'):'이 기기의 인식 파일을 확인하세요.',!ready);
        scheduleSync(50);
      }
    }catch(e){linkError=e.message;syncMessage(linkError,true)}
  }catch(e){$('status').textContent=e.message}
  finally{loading=false;render()}
  $('offline').textContent='최고관리자 전용 · 운영진 관리에는 인터넷 연결이 필요합니다.';
  if('serviceWorker' in navigator){
    try{
      await navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'});
      $('offline').textContent='최고관리자 전용 · 운영진 관리에는 인터넷 연결이 필요합니다.';
    }catch{$('offline').textContent='다시 열 때 인터넷 연결이 필요합니다.'}
  }
}
// All sign-in and review state stays in this page. Never serialize the gallery.
const boardURL='https://cafe.naver.com/f-e/cafes/30488045/menus/17?viewType=L';
let operator=null,signing=null,reviewing=false,signExpiry;
const attempted=new Map();
function cafeState(message){
  const logged=!!operator;
  $('whoBox').hidden=$('reviewCafe').hidden=!logged;
  $('connectCafe').hidden=logged;
  $('connectCafe').textContent=signing?'로그인 취소':'네이버 로그인';
  $('connectCafe').setAttribute('aria-label',$('connectCafe').textContent);
  $('who').textContent=logged?operator.user:'';
  $('cafeInfo').textContent=message||(logged?'제목과 첨부 사진, 참가자 명단을 확인한 후 게시할 수 있습니다.':'로그인만으로는 게시되지 않습니다.');
}
function disconnect(message='도우미에서 로그아웃했습니다. 네이버 계정은 네이버에서 전환하세요.'){
  const old=operator;operator=null;clearTimeout(signExpiry);cafeState(message);
  if(old)callCafe('logout',{session:old.session},10000).catch(()=>{});
}
$('disconnect').onclick=()=>disconnect();
$('connectCafe').onclick=async()=>{
  if(signing){signing.abort();return}
  if(window!==window.top)return cafeState('브라우저에서 도우미 주소를 직접 열어 주세요.');
  signing=new AbortController();
  cafeState('네이버에서 본인 계정을 확인해 주세요. 등록된 운영진만 사용할 수 있습니다.');
  try{
    const login=await loginCafe(signing.signal);
    if(signing.signal.aborted)return;
    operator=login;
    signExpiry=setTimeout(()=>disconnect('로그인이 만료됐습니다. 다시 로그인해 주세요.'),20*60*1000);
    signing=null;cafeState('네이버 로그인 완료 · 20분 동안 이 창에서만 연결됩니다.');
  }catch(e){signing=null;cafeState(e.message)}
};
function boardLink(id){
  const link=el('a',id?'등록한 글 보기 ↗':'훈련 일지 확인 ↗','cafeLink');
  link.href=id?'https://cafe.naver.com/f-e/cafes/30488045/articles/'+id:boardURL;
  link.target='_blank';link.rel='noopener noreferrer';return link;
}
function onlyClose(){return btn('돌아가기',()=>sheet.close(),'light')}
function outcome(id,duplicate=false){
  const success=Number.isSafeInteger(id)&&id>0;
  const status=success?(duplicate?'이미 등록된 후기입니다.':'카페에 등록했습니다.'):'등록 결과를 확인해 주세요.';
  view(status,paragraph(success?'대전여명달리기 · 훈련 일지':'중복 게시를 막기 위해 자동으로 다시 보내지 않습니다. 먼저 카페에서 확인해 주세요.','info'),
    boardLink(success?id:null),onlyClose());
  cafeState(status);
}
async function cafeDigest(title,body,photo){
  const bytes=new TextEncoder().encode(JSON.stringify([title,body,photo]));
  const sha=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(sha,x=>x.toString(16).padStart(2,'0')).join('');
}
const jpegHeader='data:image/jpeg;base64,';
function jpegForCafe(){
  // The display markers are separate DOM elements. A fresh JPEG excludes them and source EXIF.
  for(const q of [.91,.83,.72]){
    const data=image.toDataURL('image/jpeg',q);
    if(data.startsWith(jpegHeader+'/9j/')&&data.length<=7000000)return data.slice(jpegHeader.length);
  }
  throw Error('사진을 변환할 수 없습니다. 더 작은 JPG 사진을 골라 주세요.');
}
function checkDraft(){
  if(album.pending)return '보조 사진을 준비하고 있습니다. 잠시 후 다시 확인해 주세요.';
  if(busy||copying||loading||fetching)return '사진과 훈련 정보를 모두 불러온 뒤 확인해 주세요.';
  if(!selected)return '앨범에서 인식용 단체사진을 먼저 골라 주세요.';
  if(manual.value.trim())return '입력 중인 이름을 추가하거나 지워 주세요.';
  if(faces.some(f=>!f.name&&!f.skip))return '미확인 얼굴에 이름을 넣거나 오늘 제외를 선택해 주세요.';
  const p=currentPost();
  if(!p.title||p.title.length>100)return '훈련 제목을 1~100자로 적어 주세요.';
  if(temp.value.trim()&&readDegrees(temp.value)===null)return '기온을 숫자로 수정하거나 비워 주세요.';
  if(!p.count)return '참가자 이름을 한 명 이상 입력해 주세요.';
  if(p.body.length>12000)return '본문이 너무 깁니다. 12,000자 이내로 줄여 주세요.';
  if(!operator||operator.expires<=Date.now())return '네이버에 다시 로그인해 주세요.';
  if(window!==window.top)return '도우미 주소를 직접 열어 주세요.';
  return '';
}
function draftIssue(text){view('게시 전 확인',paragraph(text,'info'),onlyClose())}
$('reviewCafe').onclick=async()=>{
  if(reviewing||sheet.open)return;
  const issue=checkDraft();if(issue)return draftIssue(issue);
  const account=operator,{title,body}=currentPost();
  reviewing=true;
  const waiting=paragraph('확인 화면을 준비합니다. 사진과 글은 아직 전송되지 않았습니다.','info');
  view('게시 전 최종 확인',waiting,onlyClose());
  try{
    const photos=[jpegForCafe(),...album.photos()];
    if(photos.length>5)return draftIssue('보조 사진은 4장까지 첨부할 수 있습니다.');
    const photo=photos.length===1?photos[0]:photos;
    const digest=await cafeDigest(title,body,photo);
    if(!sheet.open||!panel.contains(waiting))return;
    if(attempted.has(digest))return outcome(attempted.get(digest),true);
    // Only the digest goes to the relay before the explicit, separate submit gesture.
    const check=await callCafe('prepare',{session:account.session,digest});
    if(!sheet.open||!panel.contains(waiting))return;
    if(check.board!==17||check.user!==account.user||operator!==account||!/^[0-9a-f]{64}$/.test(check.ticket))throw Error('게시판이나 계정이 변경됐습니다. 다시 로그인해 주세요.');
    if(photos.length>1&&!(check.maxPhotos>=photos.length))throw Error('중계 앱의 보조 사진 지원을 확인하지 못해 중단했습니다. 잠시 후 다시 확인하세요.');
    const previews=photos.map((data,i)=>{
      const preview=el('img','','confirmImage');
      preview.alt=i?'보조 사진 '+i:'인식용 단체사진';preview.src=jpegHeader+data;return preview;
    });
    const agree=checkLabel('게시 계정과 사진 '+photos.length+'장, 참가자 명단, 본문을 확인했습니다.');
    agree.classList.add('submitCheck');
    const flag=agree.firstChild;flag.autocomplete='off';flag.checked=false;
    let spent=false;
    const publish=action('확인하고 카페에 게시',async button=>{
      if(spent||!flag.checked||!panel.contains(agree)||!sheet.open)return;
      const now=currentPost();
      const more=album.photos();
      if(checkDraft()||operator!==account||now.title!==title||now.body!==body||jpegForCafe()!==photos[0]||
        more.length!==photos.length-1||more.some((data,i)=>data!==photos[i+1]))return draftIssue('사진, 글 또는 로그인 상태가 바뀌었습니다. 다시 확인해 주세요.');
      spent=true;flag.disabled=true;button.textContent='게시 중…';
      attempted.set(digest,null);
      try{
        const result=await callCafe('publish',{ticket:check.ticket,confirmed:true,session:account.session,club:30488045,board:17,visibility:'members',title,body,photo},photos.length>1?110000:70000);
        if(!Number.isSafeInteger(result.articleId)||result.articleId<1)return outcome(null);
        attempted.set(digest,result.articleId);outcome(result.articleId,result.duplicate===true);
      }catch(e){
        if(!e.rejected)return outcome(null);
        attempted.delete(digest);
        if(e.message.includes('로그인'))disconnect('네이버에 다시 로그인해 주세요.');
        view('카페 등록 보류',paragraph(e.message,'error'),boardLink(),onlyClose());
      }
    });
    publish.disabled=true;flag.onchange=()=>{publish.disabled=!flag.checked||spent};
    view('게시 전 최종 확인',el('strong','대전여명달리기 › 훈련 일지','targetBoard'),
      paragraph('작성자  '+account.user+'\n멤버 공개 · 검색 및 스크랩 비허용','info confirmPost'),
      el('strong',title),el('strong','첨부 사진 '+photos.length+'장'),...previews,el('div',body,'confirmPost'),
      paragraph('사진 '+photos.length+'장과 위 글을 게시합니다. 사진 위치는 네이버에서 정합니다. 3분이 지나면 다시 확인해 주세요.','cafeMeta'),
      agree,publish,btn('수정하러 돌아가기',()=>sheet.close(),'light'));
  }catch(e){
    if(!sheet.open||!panel.contains(waiting))return;
    if(e.message.includes('로그인'))disconnect('네이버에 다시 로그인해 주세요.');
    draftIssue(e.message);
  }finally{reviewing=false}
};
window.addEventListener('pagehide',()=>{
  signing?.abort();
  if(sheet.open&&panel.querySelector('.submitCheck'))sheet.close();
});
// Approve through one conditional Drive write. Preserve the exact pre-approval
// copy separately from the next normal sync backup. Never merge a stale review.
async function commitApproval(before,next,checkReservation){
  return exclusive(async()=>{
    const connection=link,rev=knownRev;
    if(!ready||!connection?.base||!rev||gallery!==before||syncJob||applying||migrationHold||
       !sameGallery(before,connection.base))throw Error('기준본이 변경됐습니다. 다시 동기화하세요.');
    applying=true;clearTimeout(syncTimer);
    let started=false;
    try{
      await V.assertLive(next);
      await V.assertVaultCurrent();await Drive.assertLinkCurrent();
      await Recovery.saveRecovery(before,'approval');
      const saved=await Recovery.loadRecovery('approval');
      if(!saved||!sameGallery(saved.gallery,before))throw Error('승인 전 백업 확인에 실패했습니다.');
      const current=await Drive.download(connection,'');
      if(current.rev!==rev||!current.remote||current.remote.migrated||!sameGallery(current.remote,before))
        throw Error('검토 중 Drive 자료가 바뀌었습니다. 최신 자료를 다시 확인하세요.');
      await checkReservation();
      await V.assertVaultCurrent();await Drive.assertLinkCurrent();
      if(gallery!==before||link!==connection||knownRev!==rev)throw Error('다른 기기에서 원본이 바뀌었습니다.');
      started=true;
      let newRev;
      try{newRev=await Drive.upload(connection,rev,next)}
      catch(e){
        // A dropped write acknowledgement is resolved by reading, never by
        // replaying the conditional write. A known rejection needs no lease.
        if(e.code!=='offline'){started=false;throw e}
      }
      const verified=await Drive.download(connection,'');
      if(!verified.rev||verified.rev===rev||(newRev&&verified.rev!==newRev)||!verified.remote||
        verified.remote.migrated||!sameGallery(verified.remote,next))throw Error('Drive 검증 실패');
      newRev=verified.rev;
      await V.assertVaultCurrent();await Drive.assertLinkCurrent();
      const stored=await V.saveVault(next);
      const updated={...connection,base:stored};
      await Drive.saveLink(updated);
      gallery=stored;link=updated;knownRev=newRev;render();
      syncMessage('동기화 완료 · 승인 전 백업 확인');
    }catch(e){
      if(started){
        syncMessage('승인 저장 결과 확인 필요',true);
        throw Object.assign(Error('저장 결과가 불확실합니다. 다시 동기화하고 2분 뒤 요청함을 확인하세요. 이미 반영된 표본은 다시 저장하지 않습니다.'),{uncertain:true});
      }
      throw e;
    }finally{applying=false}
  });
}
async function comparePhoto(file){
  if(!ready||!file||file.size>25000000||!['image/jpeg','image/png','image/webp'].includes(file.type))
    throw Error('25MB 이하의 JPG, PNG 또는 WebP 파일을 선택하세요.');
  const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
  const canvas=document.createElement('canvas');
  try{
    const scale=Math.min(1,2560/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const {ort,det,rec}=await loadEngine();
    const result=await detectFaces(ort,det,rec,ctx.getImageData(0,0,canvas.width,canvas.height));
    return result.map(({vec,box:[x,y,w,h]})=>{
      const thumb=document.createElement('canvas');thumb.width=88;thumb.height=Math.round(88*h/w);
      thumb.getContext('2d').drawImage(canvas,x,y,w,h,0,0,thumb.width,thumb.height);
      return {vec,thumb};
    });
  }finally{bitmap.close();canvas.width=canvas.height=1}
}
const office=ownerUI({
  boot:start,sync:()=>runSync(link,false,true),
  commit:commitApproval,comparePhoto,backup:()=>showRecovery('approval'),
  readVerified:async()=>{
    const g=gallery,connection=link,rev=knownRev;
    const current=async()=>{
      if(!connection||!rev||!ready||linkError||migrationHold||g.migrated||!connection.base||
        connection.base.migrated||!sameGallery(g,connection.base))return false;
      await Drive.assertLinkCurrent();await V.assertVaultCurrent();
      const remote=await Drive.download(connection,'');
      if(!remote.remote||remote.rev!==rev||remote.remote.migrated||!sameGallery(g,remote.remote))return false;
      await V.assertLive(g);await Drive.assertLinkCurrent();await V.assertVaultCurrent();
      return g===gallery&&connection===link&&rev===knownRev&&!syncJob&&!applying;
    };
    if(!await current())throw Error('기기·Drive·동기화 기준본이 같아야 공유합니다. 원본을 먼저 확인하세요.');
    return {gallery:g,validate:current};
  }
});
office.start();
