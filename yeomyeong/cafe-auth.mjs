// The relay keeps the Naver client secret and access token. Nothing is persisted here.
const endpoint='https://script.google.com/macros/s/AKfycbxjTvqZcJZa2EdnXAHi4L1ehu8oKwBDt0LlmHIhMjZbmXnsZdkr8iNS4QUOGh0eVpbm/exec';
const cancelled=()=>new Error('네이버 로그인을 취소했습니다.');
const id=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const callback=new URL('./naver.html',import.meta.url).href;

export async function callCafe(action,fields={},timeout=24000,signal){
  const controller=new AbortController(),abort=()=>controller.abort();
  if(signal?.aborted)throw cancelled();
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,timeout);
  let data;
  try{
    const response=await fetch(endpoint,{
      method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},
      credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',redirect:'follow',
      body:JSON.stringify({...fields,action}),signal:controller.signal
    });
    if(!response.ok)throw Error();
    data=await response.json();
    if(typeof data?.ok!=='boolean')throw Error();
  }catch{
    if(signal?.aborted)throw cancelled();
    throw Error('중계 서버의 응답을 확인하지 못했습니다. 게시 중이었다면 먼저 카페에서 확인해 주세요.');
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
  if(!data.ok){
    const err=Error(typeof data.error==='string'&&data.error?data.error:'카페 요청이 거절됐습니다.');
    err.rejected=!data.uncertain;
    throw err;
  }
  return data;
}

function checkRequest({url,state,proof}){
  let target;
  try{target=new URL(url)}catch{}
  const param=k=>target.searchParams.getAll(k);
  if(!target||target.origin!=='https://nid.naver.com'||target.pathname!=='/oauth2.0/authorize'||
     target.username||target.password||target.hash||!id(state)||!id(proof)||proof===state||
     param('state').length!==1||param('state')[0]!==state||
     param('response_type').length!==1||param('response_type')[0]!=='code'||
     param('redirect_uri').length!==1||param('redirect_uri')[0]!==callback||
     !param('client_id')[0]||target.href.includes(proof))throw Error('로그인 주소가 맞지 않습니다. 운영진에게 알려 주세요.');
  return target.href;
}

function waitForCode(popup,state,href,signal){
  return new Promise((resolve,reject)=>{
    let channel,watch,deadline;
    const stop=()=>{
      clearTimeout(deadline);clearInterval(watch);
      signal?.removeEventListener('abort',cancel);
      window.removeEventListener('message',direct);
      channel?.close();
    };
    function cancel(){stop();reject(cancelled())}
    function receive(data,ack){
      if(data?.type!=='ym-naver-result'||data.state!==state)return;
      try{ack({type:'ym-naver-received',state})}catch{}
      if(data.error||typeof data.code!=='string'||!data.code||data.code.length>2048)return cancel();
      stop();
      resolve(data.code);
    }
    function direct(event){
      if(event.origin===location.origin&&event.source===popup){
        receive(event.data,message=>popup.postMessage(message,location.origin));
      }
    }
    if(signal?.aborted||popup.closed)return cancel();
    signal?.addEventListener('abort',cancel,{once:true});
    window.addEventListener('message',direct);
    try{channel=new BroadcastChannel('ym-naver-'+state)}catch{}
    if(channel){
      channel.onmessage=e=>receive(e.data,msg=>channel.postMessage(msg));
      // Naver may sever the window reference using COOP. The channel survives that.
      try{popup.opener=null}catch{}
    }else{
      watch=setInterval(()=>{if(popup.closed)cancel()},800);
    }
    deadline=setTimeout(()=>{
      stop();reject(Error('로그인 시간이 지났습니다. 네이버 로그인을 다시 눌러 주세요.'));
    },180000);
    try{popup.location.replace(href)}catch{
      stop();reject(Error('네이버 로그인 창을 열 수 없습니다. 브라우저에서 팝업을 허용해 주세요.'));
    }
  });
}

// Invoke on a user gesture, before awaiting anything, to preserve popup permission.
export async function loginCafe(signal){
  if(signal?.aborted)throw cancelled();
  const popup=window.open('about:blank','_blank','popup,width=480,height=730');
  if(!popup)throw Error('팝업을 허용한 뒤 네이버 로그인을 다시 눌러 주세요.');
  try{
    popup.document.title='여명 훈련후기';
    popup.document.body.textContent='네이버 로그인 창을 여는 중입니다. 잠시만 기다려 주세요.';
    const start=await callCafe('begin',{},24000,signal);
    const href=checkRequest(start);
    const code=await waitForCode(popup,start.state,href,signal);
    const result=await callCafe('login',{state:start.state,proof:start.proof,code},24000,signal);
    if(!result.session||!result.user||!result.expires)throw Error('로그인 계정 정보를 확인하지 못했습니다.');
    return result;
  }finally{
    try{if(!popup.closed)popup.close()}catch{}
  }
}
