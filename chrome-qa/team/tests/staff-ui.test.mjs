// node --experimental-vm-modules --test tests/staff-ui.test.mjs
// VM-only integration: a DOM based on staff.html, an in-memory roster, one
// synthetic face, simulated sign-in, and no network, files or browser profile.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
if(!vm.SourceTextModule)throw Error('node --experimental-vm-modules --test tests/staff-ui.test.mjs');
const read=path=>readFile(new URL(path,import.meta.url),'utf8');
const html=await read('../yeomyeong/staff.html');
const source=await read('../yeomyeong/staff.mjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(ok,what){
  const limit=Date.now()+2000;
  while(!ok()){if(Date.now()>=limit)assert.fail(what);await tick()}
}
function deferred(){
  let resolve;
  const promise=new Promise(r=>resolve=r);return {promise,resolve};
}
class Element{
  constructor(tag){
    this.tag=tag;this.children=[];this.parentNode=null;this.value='';this.disabled=false;
    this.hidden=false;this.inert=false;this.open=false;this.checked=false;this.style={};this.dataset={};
    this.attrs={};this.className='';this.files=[];this._text='';
    this.classList={
      contains:x=>this.className.split(/\s+/).includes(x),
      add:x=>{if(!this.classList.contains(x))this.className+=' '+x},
      remove:x=>{this.className=this.className.split(/\s+/).filter(c=>c!==x).join(' ')},
      toggle:(x,force)=>force??!this.classList.contains(x)?this.classList.add(x):this.classList.remove(x)
    };
  }
  append(...xs){for(const x of xs){if(x instanceof Element)x.parentNode=this;this.children.push(x)}}
  replaceChildren(...xs){for(const e of this.children)if(e instanceof Element)e.parentNode=null;this.children=[];this._text='';this.append(...xs)}
  get firstChild(){return this.children[0]}
  get textContent(){return this._text+this.children.map(e=>e.textContent??String(e)).join('')}
  set textContent(value){this.replaceChildren();this._text=String(value)}
  get blocked(){return !!(this.disabled||this.inert||this.hidden||this.tag==='dialog'&&!this.open||this.parentNode?.blocked)}
  setAttribute(name,val){
    this.attrs[name]=String(val);
    if(name==='class')this.className=val;
    if(['disabled','hidden','inert','checked','open'].includes(name))this[name]=true;
    if(['id','value','type','placeholder'].includes(name))this[name]=val;
    if(name==='maxlength')this.maxLength=Number(val)
  }
  getAttribute(name){return this.attrs[name]??null}
  removeAttribute(name){delete this.attrs[name];if(['disabled','hidden','inert','checked','open'].includes(name))this[name]=false}
  matches(sel){
    if(sel.startsWith('.'))return this.classList.contains(sel.slice(1));
    if(sel.startsWith('#'))return this.id===sel.slice(1);
    if(sel==='input[type=checkbox]'||sel==='input[type="checkbox"]')return this.type==='checkbox';
    return this.tag===sel
  }
  querySelectorAll(selector){
    const parts=selector.split(',').map(x=>x.trim());
    return this.children.filter(x=>x instanceof Element).flatMap(x=>[
      ...(parts.some(p=>x.matches(p))?[x]:[]),...x.querySelectorAll(selector)
    ])
  }
  querySelector(sel){return this.querySelectorAll(sel)[0]||null}
  contains(el){for(let n=el;n;n=n.parentNode)if(n===this)return true;return false}
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(x=>x!==this);this.parentNode=null}
  showModal(){this.open=true}
  close(){this.open=false;this.onclose?.()}
  async click(){if(!this.disabled)return this.onclick?.({target:this,preventDefault(){}})}
  focus(){} scrollIntoView(){} select(){} setSelectionRange(){}
  getContext(){return {drawImage(){},clearRect(){},getImageData:()=>({width:this.width,height:this.height,data:new Uint8ClampedArray(16)})}}
  toDataURL(){return 'data:image/jpeg;base64,/9j/2Q=='}
}
// Only markup needed by this app. Missing IDs return null so stale bindings fail.
function parse(){
  const root=new Element('document'),stack=[root],ids=new Map();
  const tokens=html.replace(/<!--[\s\S]*?-->/g,'').match(/<[^>]+>|[^<]+/g);
  for(const token of tokens){
    if(token.startsWith('<!'))continue;
    if(token.startsWith('</')){stack.pop();continue}
    if(!token.startsWith('<')){if(token.trim())stack.at(-1).append(token);continue}
    const [,tag,attrs]=token.match(/^<([\w-]+)([^>]*)>/);
    const e=new Element(tag);
    for(const [,name,value] of attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g))e.setAttribute(name,value??'');
    if(e.id){assert.ok(!ids.has(e.id),'중복 ID '+e.id);ids.set(e.id,e)}
    if(tag==='option'&&(!stack.at(-1).children.length||e.getAttribute('selected')!==null))stack.at(-1).value=e.value;
    stack.at(-1).append(e);
    if(!['meta','img','input','link','br','hr','source','wbr','area','path','circle','rect'].includes(tag)&&!token.endsWith('/>'))stack.push(e);
  }
  return {root,get:id=>ids.get(id)??null};
}
const vector=n=>Array.from({length:128},(_,i)=>Number(i===n));
const sampleName='가상선수A',nextName='가상선수B';
function roster(name=sampleName){
  return {choices:[name,'가상기록원'],references:{[name]:[vector(1)]},samples:{[name]:1},threshold:.45,margin:.07,dates:[]}
}
const memo='가상 훈련의 마지막 바퀴를 함께 뛰었습니다.';
const account={user:'가상운영자',session:'mock-session',expires:Date.now()+3600000};
async function start(){
  const {root,get}=parse();
  const log=[],events={},clipboard=[],cache=new Map(),blocked=[];
  const listen=(k,f)=>(events[k]??=[]).push(f);
  const window={addEventListener:listen};window.top=window;window.self=window;
  const document={body:root.querySelector('body'),hidden:false,createElement:tag=>new Element(tag),getElementById:get,
    querySelector:sel=>root.querySelector(sel),querySelectorAll:sel=>root.querySelectorAll(sel),addEventListener:listen};
  let callbacks,active=false,seq=0;
  const ctrl={
    refresh:null,detect:null,copy:null,
    roster(name=sampleName){active=true;callbacks.onRoster(roster(name),++seq);callbacks.onStatus('운영진 · 명단 '+seq+'판')},
    lock(){active=false;callbacks.onLock('운영진 권한이 해제되었습니다.');callbacks.onStatus('운영진 권한이 해제되었습니다.')},
    isActive:()=>active
  };
  function openStaff(hooks){
    callbacks=hooks;
    return {
      async start(){log.push({action:'start'});if(!active)hooks.onStatus('일회용 초대 파일을 선택하세요.')},
      async redeem(text){log.push({action:'redeem'});assert.ok(text.trim());ctrl.roster()},
      async refresh(fresh){log.push({action:'refresh',fresh});return ctrl.refresh?await ctrl.refresh():active},
      async disconnect(){log.push({action:'disconnect'});ctrl.lock()},
      isActive:()=>active,
      proof(){assert.ok(active);return {id:'1'.repeat(32),token:'2'.repeat(64),seq}},
      stop(){active=false}
    };
  }
  const context=vm.createContext({
    window,document,URL,Blob,TextEncoder,TextDecoder,AbortController,ArrayBuffer,crypto:webcrypto,
    location:new URL('https://mock.invalid/run/yeomyeong/staff.html'),atob,btoa,
    navigator:{onLine:true,clipboard:{writeText:async text=>ctrl.copy?ctrl.copy(text):clipboard.push(text)}},
    addEventListener:listen,localStorage:{getItem:()=>null,setItem(){}},
    setTimeout(fn,ms){if(ms<100)queueMicrotask(fn);return {fn,ms}},clearTimeout(){},setInterval(){},clearInterval(){},
    fetch:async(url,opts={})=>{
      if(!['../training_schedule.json','../weather_data.json'].includes(url)||opts.body){
        blocked.push('unexpected fetch');throw Error('허용되지 않은 외부 요청');
      }
      return {ok:true,json:async()=>({})}
    },
    createImageBitmap:async()=>({width:320,height:240,close(){}}),
    mock:{
      openStaff,
      async detect(){log.push({action:'detect'});await ctrl.detect?.();return [{box:[12,20,32,36],vec:vector(1)}]},
      async login(signal,proof){
        assert.ok(signal&&!signal.aborted);
        log.push({action:'login',scope:proof()});return account
      },
      async call(action,payload,timeout,signal,proof){
        const scope=action==='logout'?null:proof();
        log.push({action,payload,scope});
        if(action==='prepare')return {board:17,user:account.user,ticket:'a'.repeat(64),maxPhotos:5};
        if(action==='publish')return {articleId:123};
        if(action==='logout')return {};
        throw Error('예상하지 못한 모의 동작')
      }
    }
  });
  // Use the real matching and album modules. Only the model and detector
  // operations, session service and external cafe bridge are test doubles.
  const deps={
    'staff.mjs':source,
    'inbox-staff.mjs':await read('../yeomyeong/inbox-staff.mjs'),
    'inbox-codec.mjs':await read('../yeomyeong/inbox-codec.mjs'),
    'staff-session.mjs':'export const openStaff=mock.openStaff;',
    'core.mjs':"export {matchFaces} from './matcher.mjs'; export const detectFaces=mock.detect;",
    'matcher.mjs':await read('../inputs/yeomyeong/core.mjs'),
    'album.mjs':await read('../inputs/yeomyeong/album.mjs'),
    'models.mjs':'export const hasAssets=async()=>true,loadAssets=async()=>({wasm:1,det:2,rec:3}),importModels=async()=>({}),saveAssets=async()=>{};',
    'ort.wasm.bundle.min.mjs':'export const env={wasm:{}},InferenceSession={create:async()=>({release(){}})};',
    'cafe-auth.mjs':'export const loginCafe=mock.login,callCafe=mock.call;'
  };
  function moduleFor(spec){
    const path=spec.replace(/^\.\//,'').split('?')[0];
    assert.ok(Object.hasOwn(deps,path),'운영진 앱 예외 의존성 '+path);
    if(cache.has(path))return cache.get(path);
    const mod=new vm.SourceTextModule(deps[path],{context,identifier:path,
      initializeImportMeta(meta){meta.url=new URL(path,context.location).href},
      async importModuleDynamically(name){const m=moduleFor(name);if(m.status==='unlinked')await m.link(moduleFor);await m.evaluate();return m}
    });
    cache.set(path,mod);return mod;
  }
  const mod=moduleFor('staff.mjs');await mod.link(moduleFor);await mod.evaluate();
  await until(()=>log.some(x=>x.action==='start'),'운영진 세션이 시작되지 않았습니다.');
  await tick();
  function byLabel(text){
    const e=get('panel').querySelectorAll('button').find(b=>b.textContent===text);
    assert.ok(e,'버튼 누락 '+text+' / '+get('panel').textContent.slice(0,240));return e;
  }
  function input(id,val){
    const e=get(id);assert.ok(!e.blocked,'편집 차단 '+id);e.value=val;e.oninput?.({target:e})
  }
  async function click(id){
    const e=get(id);assert.ok(e&&!e.blocked,'버튼 차단 '+id);await e.click();await tick()
  }
  const calls=action=>log.filter(x=>x.action===action);
  async function login(){
    const invite=get('invite');
    const text=JSON.stringify({type:'ym-staff-v1',id:'1'.repeat(32),invite:'3'.repeat(64),key:'4'.repeat(64)});
    if(invite.type==='file'){
      invite.files=[{name:'virtual-invite.txt',size:text.length,text:async()=>text}];
      await invite.onchange?.({target:invite});
    }else input('invite',text);
    await click('redeem');
    assert.equal(calls('redeem').length,1);assert.equal(get('workspace').hidden,false);
  }
  function photo(){
    const e=get('library');e.files=[{name:'mock.jpg',type:'image/jpeg',size:42}];e.onchange({target:e});
  }
  async function recognize(){
    photo();await until(()=>get('faces').querySelector('button'),get('status').textContent||'인식 결과 없음');
    assert.ok(get('faces').textContent.includes(sampleName),'실제 matchFaces 결과가 표시되지 않음');
    assert.equal(calls('detect').length,1)
  }
  async function attend(){
    await login();await recognize();
    await get('faces').querySelector('button').click();
    assert.equal(get('sheet').open,true);
    assert.doesNotMatch(get('panel').textContent,/얼굴 등록|보강|회원 삭제|복원/);
    await byLabel('오늘 명단에 반영').click();
    assert.ok(get('out').textContent.includes(sampleName));
    input('training','가상 훈련');input('story',memo);assert.equal(get('memoOut').textContent,memo)
  }
  async function preview(){
    await attend();await click('connectCafe');assert.equal(calls('login').length,1);
    await click('reviewCafe');assert.equal(calls('prepare').length,1,get('panel').textContent);
    assert.equal(calls('publish').length,0);
    const {payload}=calls('prepare')[0];assert.deepEqual(Object.keys(payload).sort(),['digest','session']);
    assert.match(payload.digest,/^[a-f0-9]{64}$/);
    const panel=get('panel');assert.ok(panel.textContent.includes(memo));assert.ok(panel.textContent.includes(sampleName));
    const flag=panel.querySelector('.submitCheck')?.firstChild;
    const publish=byLabel('확인하고 카페에 게시');assert.ok(flag);assert.equal(flag.checked,false);assert.ok(publish.disabled);
    await publish.click();assert.equal(calls('publish').length,0);
    flag.checked=true;flag.onchange();assert.equal(publish.disabled,false);return publish
  }
  assert.deepEqual(blocked,[]);
  return {root,get,ctrl,log,calls,blocked,clipboard,click,input,login,photo,recognize,attend,preview,byLabel};
}

test('초기 잠금과 운영진 경로의 관리 기능 제외',async()=>{
  const t=await start();
  assert.ok(t.get('workspace').hidden);assert.ok(!t.get('access').blocked);
  assert.ok(t.get('pick').blocked);assert.ok(t.get('reviewCafe').blocked);
  for(const id of ['manage','syncStatus','backgroundEdit'])assert.equal(t.get(id),null);
  assert.doesNotMatch(source,/\baddSample\(|\bsaveVault\(|\bexportBackup\(|\bimportBackup\(|\bremoveMember\(|\breconnect\(/);
  assert.doesNotMatch(t.root.querySelectorAll('button').map(e=>e.textContent).join(' '),/회원 관리|백업|복원|얼굴 등록|배경 편집/);
  await t.login();assert.ok(!t.get('pick').blocked);assert.equal(t.calls('login').length,0);
  assert.deepEqual(t.blocked,[]);
});
test('사진에서 이름 확인, 출석 명단과 후기 입력',async()=>{
  const t=await start();await t.attend();
  assert.equal(t.get('count').textContent,'1명');
  t.input('manual','가상기록원');await t.click('add');
  assert.equal(t.get('count').textContent,'2명');assert.match(t.get('out').textContent,/가상기록원/);
  assert.equal(t.calls('publish').length,0);assert.deepEqual(t.blocked,[]);
});
test('카페 모의 게시에는 확인과 최신 권한이 필요하며 중복 제출을 막음',async()=>{
  const t=await start(),publish=await t.preview();
  const before=t.calls('refresh').length;
  await publish.click();assert.ok(t.calls('refresh').length>before);
  assert.equal(t.calls('publish').length,1,t.get('panel').textContent);
  for(const action of ['login','prepare','publish']){
    const scope=t.calls(action)[0].scope;
    assert.deepEqual(Object.keys(scope).sort(),['id','seq','token']);
    assert.equal(scope.seq,1);assert.equal(scope.token,'2'.repeat(64));
  }
  const {payload}=t.calls('publish')[0];
  assert.equal(payload.board,17);assert.equal(payload.visibility,'members');assert.equal(payload.confirmed,true);
  assert.ok(payload.body.includes(memo)&&payload.body.includes(sampleName));
  assert.equal(payload.photo,'/9j/2Q==');assert.equal(payload.title,'가상 훈련');
  assert.doesNotMatch(JSON.stringify(payload),/references|가상기록원|STUB-TEAM|threshold|4{64}|3{64}/);
  await publish.click();assert.equal(t.calls('publish').length,1);assert.deepEqual(t.blocked,[]);
});
test('최종 확인 후 새 권한 조회 실패 시 게시하지 않음',async()=>{
  const t=await start(),publish=await t.preview();
  t.ctrl.refresh=async()=>false;
  await publish.click();assert.equal(t.calls('publish').length,0);
});
test('열린 미리보기 중 명단 변경 시 기존 사진 인식과 승인 폐기',async()=>{
  const t=await start(),publish=await t.preview();
  t.ctrl.roster(nextName);await tick();
  assert.ok(!t.get('panel').contains(publish));
  for(const id of ['faces','out','marks'])assert.ok(!t.get(id).textContent.includes(sampleName));
  await publish.click();assert.equal(t.calls('publish').length,0);
});
test('열린 미리보기 중 권한 상실 시 화면과 초안 잠금',async()=>{
  const t=await start(),publish=await t.preview();t.ctrl.lock();await tick();
  assert.ok(t.get('workspace').hidden);assert.ok(!t.get('access').blocked);
  assert.ok(!t.get('panel').contains(publish));
  assert.ok(!t.root.textContent.includes(sampleName));assert.notEqual(t.get('story').value,memo);
  await publish.click();assert.equal(t.calls('publish').length,0);
});
for(const loss of [true,false])test('사진 분석 중 '+(loss?'권한 상실':'명단 교체')+' 시 지연 결과 폐기',async()=>{
  const t=await start();await t.login();const wait=deferred();t.ctrl.detect=()=>wait.promise;
  t.photo();await until(()=>t.calls('detect').length,'가상 분석 시작 대기 초과');
  if(loss)t.ctrl.lock();else t.ctrl.roster(nextName);
  wait.resolve();await tick();await tick();
  assert.equal(t.get('faces').querySelectorAll('button').length,0);
  assert.equal(t.get('marks').querySelectorAll('button').length,0);
  assert.equal(t.get('count').textContent,'0명');
  assert.equal(t.calls('publish').length,0);
});
for(const loss of [true,false])test('게시 권한 재확인 중 '+(loss?'권한 상실':'명단 교체')+' 시 승인 폐기',async()=>{
  const t=await start(),publish=await t.preview(),wait=deferred();
  const before=t.calls('refresh').length;
  t.ctrl.refresh=()=>wait.promise;
  const pending=publish.click();await until(()=>t.calls('refresh').length>before,'게시 직전 권한 확인 누락');
  assert.equal(t.calls('publish').length,0);
  if(loss)t.ctrl.lock();else t.ctrl.roster(nextName);
  wait.resolve(true);await pending;
  assert.equal(t.calls('publish').length,0,'이미 만료된 화면의 확인으로 게시하면 안 됩니다.');
  assert.ok(!t.get('panel').contains(publish));
});

for(const loss of [true,false])test('복사 실패 전 '+(loss?'권한 상실':'명단 변경')+' 시 예전 명단을 수동 복사 창에 표시하지 않음',async()=>{
  const t=await start(),wait=deferred();await t.attend();
  let attempted=false;
  t.ctrl.copy=async text=>{
    attempted=text.includes(sampleName);await wait.promise;throw Error('clipboard permission denied')
  };
  await t.click('copyRoster');assert.ok(attempted);
  if(loss)t.ctrl.lock();else t.ctrl.roster(nextName);
  wait.resolve();await tick();await tick();
  assert.ok(!t.get('panel').querySelector('textarea')?.value.includes(sampleName));
  assert.ok(!t.get('sheet').open);
});
