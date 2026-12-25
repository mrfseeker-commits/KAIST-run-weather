// Strip the one-time authorization response before doing any other work.
const params=new URLSearchParams(location.search);
history.replaceState(null,'',location.pathname);
const status=document.getElementById('message');
document.getElementById('closeLogin').onclick=()=>window.close();

function returnResult(){
  const state=params.get('state'),code=params.get('code');
  if(!state||!/^[a-f0-9]{64}$/.test(state)||params.getAll('state').length!==1||window.top!==window.self){
    status.textContent='로그인 요청을 확인할 수 없습니다. 도우미에서 다시 로그인해 주세요.';
    return;
  }
  const failed=params.has('error')||!code||params.getAll('code').length!==1||code.length>2048;
  const result={type:'ym-naver-result',state,...(failed?{error:true}:{code})};
  let channel;
  const timer=setTimeout(()=>{
    channel?.close();
    status.textContent='도우미 창과의 연결을 확인하지 못했습니다. 원래 화면에서 로그인 상태를 확인해 주세요.';
  },12000);
  const received=msg=>{
    if(msg?.type!=='ym-naver-received'||msg.state!==state)return;
    clearTimeout(timer);channel?.close();
    status.textContent=failed?'네이버 로그인이 취소되었습니다.':'로그인 결과를 도우미에 전달했습니다.';
    window.close();
  };
  try{
    channel=new BroadcastChannel('ym-naver-'+state);
    channel.onmessage=event=>received(event.data);
    channel.postMessage(result);
  }catch{}
  if(window.opener){
    window.addEventListener('message',event=>{
      if(event.origin===location.origin&&event.source===window.opener)received(event.data);
    });
    window.opener.postMessage(result,location.origin);
  }
}
returnResult();
