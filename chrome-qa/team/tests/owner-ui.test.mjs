// node --experimental-vm-modules --test tests/owner-ui.test.mjs
// No HTTP listener, real credentials, model files or browser profiles. Browser
// modules are loaded unmodified, including the demo-only owner entry point.
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createService,initOwner} from '../server/service.mjs';
import {ownerCredential} from '../yeomyeong/team-client.mjs';
import {randomHex,asGallery,openBox} from '../yeomyeong/team-codec.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
if(!vm.SourceTextModule)throw Error('node --experimental-vm-modules --test tests/owner-ui.test.mjs');
const read=path=>readFile(new URL(path,import.meta.url),'utf8');
const html=await read('../yeomyeong/demo-owner.html');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(ok,what){
  const limit=Date.now()+5000;
  while(!ok()){if(Date.now()>=limit)assert.fail(what);await tick()}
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
function memoryDB(){
  const dbs=new Map();
  return {dbs,open(name){
    const req={};
    queueMicrotask(()=>{
      const isNew=!dbs.has(name);
      if(isNew)dbs.set(name,new Map());
      const m=dbs.get(name);
      req.result={close(){},objectStoreNames:{contains:()=>false},createObjectStore(){},
        transaction(){
          let aborted=false;
          const store={count(k){
            const read={};queueMicrotask(()=>{read.result=Number(m.has(k));tx.oncomplete()});return read;
          },get(k){
            const read={};
            queueMicrotask(()=>{read.result=structuredClone(m.get(k));read.onsuccess?.();
              if(aborted)tx.onabort();else tx.oncomplete()});
            return read;
          },put(v,k){m.set(k,structuredClone(v))},delete(k){m.delete(k)},clear(){m.clear()}};
          const tx={abort(){aborted=true},objectStore:()=>store};
          return tx;
        }};
      if(isNew)req.onupgradeneeded?.();req.onsuccess();
    });return req;
  }};
}
async function setup(t){
  const folder=mkdtempSync(join(tmpdir(),'ym-owner-ui-')),database=join(folder,'team.sqlite');
  const owner=JSON.stringify({type:'ym-owner-v1',secret:randomHex()});
  const {token}=await ownerCredential(owner);
  let service;
  t.after(()=>{service?.close();rmSync(folder,{recursive:true,force:true})});
  assert.ok(initOwner(database,token).ok);
  service=createService({database});
  const auth=randomHex(),pair='YM1.'+auth+'.'+randomHex(),calls=[],unexpected=[];
  let data='',rev='',writes=0,offline=false;
  const response=(value,ok=true)=>({ok,json:async()=>structuredClone(value)});
  async function fetch(path,opts={}){
    if(['../training_schedule.json','../weather_data.json'].includes(path)&&!opts.body)return response({});
    const b=JSON.parse(opts.body??'{}');
    if(opts.method==='POST'&&opts.credentials==='omit'){
      if(path==='/api/team'){
        calls.push(b.op);
        return response(service.dispatch(b));
      }
      if(path==='/api/demo-init'&&b.token===token){
        calls.push('init');return response({pair});
      }
      if(path==='/api/personal-drive'&&b.auth===auth){
        calls.push('drive-'+b.action);
        if(offline)throw Error('mock offline');
        if(b.action==='read')return response(b.known&&b.known===rev?{ok:true,rev,unchanged:true}:{ok:true,rev,data});
        if(b.action==='write'&&b.data?.startsWith('YMDB1.')){
          if(b.expected!==rev)return response({ok:false,error:'conflict'});
          data=b.data;rev='r'+(++writes);return response({ok:true,rev});
        }
      }
    }
    unexpected.push('unknown');throw Error('허용되지 않은 요청');
  }
  t.after(()=>assert.deepEqual(unexpected,[]));
  const db=memoryDB(),downloads=[],urls=new Map();
  class MockURL extends URL{
    static createObjectURL(blob){const url='blob:mock-'+urls.size;urls.set(url,blob);return url}
    static revokeObjectURL(url){urls.delete(url)}
  }
  async function browser(){
    const {root,get}=parse(),timers=new Set(),modules=new Map();
    const document={
      getElementById:get,body:root.querySelector('body'),hidden:false,addEventListener(){},
      createElement(tag){
        const e=new Element(tag);
        if(tag==='a')e.onclick=()=>downloads.push({name:e.download,blob:urls.get(e.href)});
        return e;
      }
    };
    const location=new URL('https://mock.invalid/yeomyeong/demo-owner.html');
    let reloads=0;
    location.reload=()=>{reloads++};
    const window={addEventListener(){}};window.top=window;
    const context=vm.createContext({
      ArrayBuffer,TextEncoder,TextDecoder,AbortController,crypto:webcrypto,atob,btoa,URL:MockURL,Blob,
      indexedDB:db,location,navigator:{onLine:true},window,document,fetch,queueMicrotask,
      localStorage:{getItem:()=>null,setItem(){}},confirm:()=>true,
      setTimeout(fn,ms){const task={fn,ms};timers.add(task);return task},
      clearTimeout:t=>timers.delete(t),setInterval(){},clearInterval(){}
    });
    function load(spec){
      const file=spec.replace(/^\.\//,'').split('?')[0];
      assert.match(file,/^[a-z0-9-]+\.mjs$/);
      if(!modules.has(spec))modules.set(spec,read('../yeomyeong/'+file).then(code=>
        new vm.SourceTextModule(code,{context,identifier:spec,initializeImportMeta(meta){meta.url=new URL(spec,location).href}})));
      return modules.get(spec);
    }
    const entry=html.match(/<script type="module" src="([^"]+)"/)[1];
    assert.equal(entry,'./demo-owner.mjs');
    const app=await load(entry);await app.link(load);await app.evaluate();
    await until(()=>!!get('ownerIn').onclick,'인증 창 시작 실패');
    async function fire(ms){
      const task=[...timers].find(x=>x.ms===ms);
      assert.ok(task,'예정된 동기화 없음 '+ms+'ms · '+get('syncStatus').textContent);
      timers.delete(task);await task.fn();await tick();
    }
    async function click(element){
      const e=typeof element==='string'?get(element):element;
      assert.ok(e,'버튼 누락');assert.ok(!e.blocked,'버튼 비활성 '+e.textContent);
      await e.click();
    }
    async function login(text=owner){
      get('ownerFile').files=[new Blob([text],{type:'application/json'})];
      await click('ownerIn');
    }
    async function synced(){
      await fire(50);assert.match(get('syncStatus').textContent,/동기화 완료/);
      await fire(0);
    }
    async function invite(){
      get('alias').value='가상 휴대폰';
      await click('issue');
      assert.match(get('teamMsg').textContent,/초대 파일 발급 완료/);
      assert.match(get('deviceList').textContent,/가상 휴대폰.*초대 대기/);
      await fire(0);
      const {name,blob}=downloads.at(-1);
      assert.match(name,/^Yeomyeong_Invite_[a-f0-9]{6}\.json$/);
      const file=JSON.parse(await blob.text());
      assert.deepEqual(Object.keys(file).sort(),['id','invite','key','type']);
      assert.equal(file.type,'ym-staff-v1');
      return file;
    }
    async function remove(name,sampleOnly=false){
      const panel=get('panel'),button=text=>panel.querySelectorAll('button').find(x=>x.textContent===text);
      await click('manage');
      await click(panel.querySelectorAll('button').find(x=>x.textContent.startsWith(name)));
      await click(sampleOnly?panel.querySelector('.sampleRow').querySelector('button'):button('회원 삭제'));
      await click(button('삭제'));
      assert.equal(panel.querySelector('.error'),null);
      await click('close');
      assert.match(get('syncStatus').textContent,/동기화 대기/);
    }
    return {get,click,login,fire,synced,invite,remove,reloads:()=>reloads};
  }
  function redeem({id,invite,key}){
    const newToken=randomHex();
    const issue=()=>service.dispatch({op:'redeem',id,token:invite,newToken});
    assert.ok(issue().ok);assert.equal(issue().ok,false);
    const read=()=>service.dispatch({op:'read',id,token:newToken,known:0});
    async function roster(){
      const r=read();assert.ok(r.ok);
      return asGallery(await openBox(key,id,r.seq,r.tag,r.box));
    }
    return {read,roster};
  }
  return {browser,calls,downloads,redeem,writes:()=>writes,setOffline:b=>{offline=b}};
}

test('관리자 인증 실패 시 명단·Drive 차단, 올바른 인증 후 재접속 및 로그아웃',async t=>{
  const env=await setup(t),a=await env.browser();
  assert.equal(a.get('ownerArea').hidden,true);assert.deepEqual(env.calls,[]);
  await a.login(JSON.stringify({type:'ym-owner-v1',secret:randomHex()}));
  assert.equal(a.get('ownerArea').hidden,true);assert.ok(a.get('ownerError').textContent);
  assert.deepEqual(env.calls,['list']);
  await a.login();await a.synced();
  assert.equal(a.get('ownerGate').hidden,true);assert.equal(a.get('ownerArea').hidden,false);
  assert.match(a.get('badge').textContent,/회원 3명/);assert.equal(env.writes(),1);
  const b=await env.browser();await b.synced();
  assert.match(b.get('badge').textContent,/회원 3명/);assert.equal(env.writes(),1);
  await b.click('signOutOwner');assert.equal(b.reloads(),1);
  const n=env.calls.length,c=await env.browser();
  assert.equal(c.get('ownerArea').hidden,true);assert.equal(env.calls.length,n);
});

test('일회용 초대, 회원과 얼굴 표본 삭제 후 자동 갱신, 회수 후 읽기 거부',async t=>{
  const env=await setup(t),a=await env.browser();
  await a.login();await a.synced();
  const device=env.redeem(await a.invite());
  assert.deepEqual((await device.roster()).choices,['가상회원가','가상회원나','가상회원다']);
  await a.click('reloadDevices');assert.match(a.get('deviceList').textContent,/사용 중/);
  await a.remove('가상회원나');
  assert.equal(env.writes(),1);
  await a.fire(1800);await a.fire(0);
  assert.match(a.get('teamMsg').textContent,/회원 2명.*갱신 완료/);assert.equal(env.writes(),2);
  assert.deepEqual((await device.roster()).choices,['가상회원가','가상회원다']);
  await a.remove('가상회원가',true);
  await a.fire(1800);await a.fire(0);
  assert.equal(env.writes(),3);
  const final=await device.roster();
  assert.deepEqual(final.choices,['가상회원가','가상회원다']);
  assert.deepEqual(Object.keys(final.references),['가상회원다']);
  assert.equal(env.calls.filter(x=>x==='publish').length,3);
  await a.click(a.get('deviceList').querySelector('button'));
  assert.match(a.get('teamMsg').textContent,/회수 완료/);
  assert.equal(device.read().code,'denied');assert.match(a.get('deviceCount').textContent,/기기 0대/);
});

test('Drive 오프라인 중 초대 및 자동 배포 보류, 복구 후 검증된 명단만 전송',async t=>{
  const env=await setup(t),a=await env.browser();
  await a.login();await a.synced();
  env.setOffline(true);a.get('alias').value='가상 휴대폰';await a.click('issue');
  assert.equal(env.downloads.length,0);assert.ok(!env.calls.includes('invite'));
  env.setOffline(false);const device=env.redeem(await a.invite());
  const seq=device.read().seq;
  env.setOffline(true);
  await a.remove('가상회원나');await a.fire(1800);
  assert.equal(env.writes(),1);assert.equal(device.read().seq,seq);
  assert.equal(env.calls.filter(x=>x==='publish').length,1);
  env.setOffline(false);await a.click('pushTeam');await a.fire(0);
  assert.equal(env.writes(),2);assert.ok(device.read().seq>seq);
  assert.deepEqual((await device.roster()).choices,['가상회원가','가상회원다']);
  assert.equal(env.calls.filter(x=>x==='publish').length,2);
});

test('관리자 인증 직후 Drive 초기화 실패 시 잠금과 안내 유지, 복구 후 같은 화면에서 재시도',async t=>{
  const env=await setup(t),a=await env.browser();
  env.setOffline(true);await a.login();
  assert.deepEqual(env.calls,['list','init','drive-read']);
  assert.equal(env.writes(),0);
  assert.equal(a.get('ownerArea').hidden,true);
  assert.equal(a.get('ownerGate').hidden,false);
  assert.equal(a.get('ownerError').blocked,false);
  assert.match(a.get('ownerError').textContent,/확인/);
  assert.equal(a.get('issue').blocked,true);
  assert.equal(a.get('manage').blocked,true);
  assert.equal(a.get('ownerIn').blocked,false);
  env.setOffline(false);await a.login();await a.synced();
  assert.equal(a.get('ownerArea').hidden,false);
  assert.equal(a.get('ownerGate').hidden,true);
  assert.match(a.get('badge').textContent,/회원 3명/);
  assert.equal(env.writes(),1);
});
