// node --test tests/inbox-staff.test.mjs
// Real proposal UI, similarity and quality scoring. The DOM, camera canvas
// and receipt are synthetic. No browser profile, network, photos or account.
import {test} from 'node:test';
import {proposalPanel} from '../yeomyeong/inbox-staff.mjs';

// Avoid assertion diffs, serialized payloads and transport exception messages
// in CI. Every failure label below is a fixed string.
class CheckFailure extends Error {}
function check(ok,label){if(!ok)throw new CheckFailure(label)}
function scenario(title,run){
  test(title,async t=>{
    const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
    t.after(()=>{
      if(previous)Object.defineProperty(globalThis,'document',previous);
      else delete globalThis.document;
    });
    try{await run()}
    catch(e){throw new Error(e instanceof CheckFailure?e.message:'테스트 실행 중 예외가 발생했습니다.')}
  });
}
async function blocked(action,expected){
  try{await action()}
  catch(e){
    check(typeof e?.message==='string'&&expected.test(e.message),'차단 사유를 확인하세요.');
    return;
  }
  check(false,'검토 요청이 차단되지 않았습니다.');
}

class Element{
  constructor(tag){this.tag=tag;this.children=[];this.disabled=false;this.events={}}
  append(...items){this.children.push(...items)}
  contains(el){return this===el||this.children.some(child=>child.contains(el))}
  find(tag){
    if(this.tag===tag)return this;
    for(const child of this.children){const found=child.find(tag);if(found)return found}
  }
  setAttribute(){}
  addEventListener(type,fn){this.events[type]=fn}
  dispatchEvent(event){this.events[event.type]?.(event)}
}

function setup({name='가상가',suggested=name,score=.8,box=[70,50,80,96],other,flat=false,
                reason,receipt=async()=>true}={}){
  const calls={draw:0,encode:0,submit:0,validPayload:false};
  const image={width:300,height:200};
  const jpeg='data:image/jpeg;base64,/9j/2Q=='; // Encoding marker only
  class Canvas extends Element{
    getContext(){
      return {
        drawImage:(source,x,y,w,h,dx,dy,dw,dh)=>{
          calls.draw++;
          check(source===image&&w===h&&w<image.width&&x>=0&&y>=0&&
            x+w<=image.width&&y+h<=image.height,'얼굴 영역이 원본 범위를 벗어났습니다.');
          check(dx===0&&dy===0&&dw===144&&dh===144,'잘라낸 사진 크기가 다릅니다.');
        },
        getImageData:()=>{
          // Alternating stripes yield detail. A uniform tile has none.
          const data=new Uint8ClampedArray(144*144*4);
          for(let i=0;i<data.length;i+=4){
            data.fill(flat?22:(i/4%2)*255,i,i+3);
            data[i+3]=255;
          }
          return {data};
        }
      };
    }
    toDataURL(type,quality){
      calls.encode++;
      check(type==='image/jpeg'&&quality===.84&&this.width===144&&this.height===144,
        '전송용 사진 형식을 확인하세요.');
      return jpeg;
    }
  }
  globalThis.document={createElement:tag=>tag==='canvas'?new Canvas(tag):new Element(tag)};
  const reference=Array.from({length:128},(_,i)=>Number(i===0));
  const vector=Float32Array.from(reference,(_,i)=>i===0?score:i===1?Math.sqrt(1-score*score):0);
  const face={name:suggested,box,vec:vector},faces=other?[face,{box:other}]:[face];
  const gallery={choices:['가상가','가상나'],references:{가상가:[reference]},
    bindings:{가상가:'a'.repeat(64),가상나:'b'.repeat(64)}};
  const input=new Element('input');input.value=name;
  let active=true;
  async function submit(payload){
    calls.submit++;
    // Keep only the verdict and counters, never the submitted object.
    calls.validPayload=Reflect.ownKeys(payload).sort().join(',')==='binding,consent,crop,name,quality,reason,vec'&&
      payload.consent===true&&payload.name===name&&payload.reason===reason&&
      payload.binding===(gallery.bindings[name]??'')&&payload.crop===jpeg&&
      Number.isInteger(payload.quality)&&payload.quality>=25&&payload.quality<=100&&
      Array.isArray(payload.vec)&&payload.vec.length===128&&vector.every((v,i)=>payload.vec[i]===v);
    return receipt();
  }
  const options={face,faces,image,gallery,input,submit,isCurrent:()=>active};
  const open=()=>proposalPanel(options);
  const panel=open(),flag=panel.find('input'),canvas=panel.find('canvas');
  function agree(){flag.checked=true;flag.onchange()}
  return {calls,input,gallery,panel,flag,canvas,open,agree,expire:()=>{active=false},
    send:()=>panel.sendIfAgreed(name)};
}

scenario('얼굴별 동의 전에는 사진을 자르지 않고 이름 변경 시 동의와 미리보기를 폐기한다',async()=>{
  const t=setup();
  check(t.flag.id==='proposalConsent'&&!t.flag.checked,'처음에는 동의란이 비어 있어야 합니다.');
  check(!t.panel.find('button'),'별도 전송 버튼이 있습니다.');
  check(await t.send()===false&&t.calls.draw===0&&t.calls.encode===0&&t.calls.submit===0,
    '동의 전에 사진을 처리했습니다.');
  t.agree();
  check(t.canvas.width===144&&!t.canvas.hidden&&t.calls.encode===0,'미리보기 단계에서 사진을 인코딩했습니다.');
  t.input.value='가상나';t.input.dispatchEvent({type:'input'});
  check(!t.flag.checked&&t.canvas.width===1&&t.canvas.hidden,'이름 변경 후 동의가 남았습니다.');
  check(await t.send()===false&&t.calls.submit===0,'이전 이름으로 전송했습니다.');
});

for(const [label,reason,options] of [
  ['신규 이름','new',{name:'가상다',suggested:''}],
  ['인식 후보 없음','missing',{suggested:''}],
  ['잘못된 자동 이름 정정','correct',{name:'가상나',suggested:'가상가'}],
  ['낮은 유사도','low',{score:.48}],
  ['인식된 회원의 다른 복장','alternate',{score:.8,receipt:async()=>({ok:true})}]
]){
  scenario(label+' 사유와 필수 항목만 전송하고 같은 얼굴은 재접수하지 않는다',async()=>{
    const t=setup({...options,reason});
    t.agree();
    check(await t.send()===true&&t.calls.validPayload,'검토 사유나 전송 항목이 다릅니다.');
    check(!t.flag.checked&&t.canvas.hidden&&t.canvas.width===1,'접수 후 사진이나 동의가 남았습니다.');
    check(await t.send()===false&&await t.open().sendIfAgreed(t.input.value)===false&&
      t.calls.submit===1&&t.calls.encode===1,'동일한 얼굴을 여러 번 전송했습니다.');
  });
}

for(const [label,options,message] of [
  ['너무 작은 얼굴',{box:[10,10,20,30]},/작습니다/],
  ['다른 얼굴과 일부 겹치는 영역',{other:[156,68,56,60]},/다른 사람/],
  ['이미 등록된 표본과 거의 같은 얼굴',{score:.9999},/거의 같습니다/],
  ['선명도가 부족한 사진',{flat:true},/흐리/]
]){
  scenario(label+'은 인코딩과 전송을 차단한다',async()=>{
    const t=setup(options);t.agree();
    await blocked(t.send,message);
    check(!t.calls.encode&&!t.calls.submit,'차단 대상 사진을 전송용으로 준비했습니다.');
  });
}

scenario('미리보기 이후 세션이 만료되면 전송하지 않는다',async()=>{
  const t=setup();t.agree();t.expire();
  await blocked(t.send,/바뀌/);
  check(!t.calls.submit&&!t.calls.encode,'만료된 세션에서 사진을 전송했습니다.');
});

scenario('동시에 두 번 확인해도 한 건만 접수한다',async()=>{
  const {promise,resolve}=Promise.withResolvers();
  const t=setup({receipt:()=>promise});t.agree();
  const first=t.send();
  const locked=t.input.disabled&&t.flag.disabled,second=blocked(t.send,/이미/);
  resolve(true);
  const [accepted]=await Promise.all([first,second]);
  check(locked,'요청 중에도 입력할 수 있습니다.');
  check(accepted===true&&t.calls.submit===1&&!t.input.disabled,'중복 전송 또는 입력 잠금 오류입니다.');
});

for(const [label,result] of [['접수 거부',false],['접수 확인 누락',undefined]]){
  scenario(label+' 시 성공 처리하지 않고 동의를 해제한다',async()=>{
    const t=setup({receipt:async()=>result});t.agree();
    await blocked(t.send,/확인/);
    check(!t.flag.checked&&!t.input.disabled&&t.canvas.hidden,'실패 후 입력 상태가 복구되지 않았습니다.');
    check(await t.send()===false&&t.calls.submit===1,'다시 동의하지 않고 재전송했습니다.');
  });
}

scenario('동의란이 화면에서 제거되면 전송하지 않는다',async()=>{
  const t=setup();t.agree();t.panel.children=[];
  check(await t.send()===false&&!t.calls.submit&&!t.calls.encode,'동의란 없이 전송했습니다.');
});

scenario('입력 이벤트 없이 이름이 달라져도 전송 직전에 다시 확인한다',async()=>{
  const t=setup();t.agree();t.input.value='가상나';
  await blocked(t.send,/이름/);
  check(!t.calls.submit&&!t.calls.encode,'이름이 바뀐 뒤 전송했습니다.');
});

scenario('기존 회원의 최신 식별 정보가 없으면 새 회원으로 우회하지 않는다',async()=>{
  const t=setup();t.gallery.bindings={};t.agree();
  await blocked(t.send,/바뀌/);
  check(!t.calls.submit&&!t.calls.encode,'회원 식별 정보가 없는 요청이 전송됐습니다.');
});
