// Same-origin endpoint for the existing Naver callback's BroadcastChannel.
// Never load the attendance app, access storage, or accept a return URL.
const staffOrigin='https://yeomyeong-team.hulkhogun.chatgpt.site';
const callback='https://mrfseeker-commits.github.io/run/yeomyeong/naver.html';
const parentWindow=window.opener;
const status=document.getElementById('message'),go=document.getElementById('continue');
let state,href,popup,channel,delivered=false,timeout;
function validURL(data){
  try{
    if(typeof data?.url!=='string'||data.url.length>8192||typeof data.state!=='string'||
      !/^[a-f0-9]{64}$/.test(data.state))return;
    const u=new URL(data.url);
    const only=(k,v)=>u.searchParams.getAll(k).length===1&&u.searchParams.get(k)===v;
    if(u.origin==='https://nid.naver.com'&&u.pathname==='/oauth2.0/authorize'&&
       !u.username&&!u.password&&!u.hash&&only('state',data.state)&&only('redirect_uri',callback)&&
       only('response_type','code')&&u.searchParams.getAll('client_id').length===1&&
       u.searchParams.get('client_id'))return u.href;
  }catch{}
}
function finish(message){
  window.removeEventListener('message',receive);
  clearTimeout(timeout);channel?.close();go.disabled=true;
  try{if(popup&&!popup.closed)popup.close()}catch{}
  status.textContent=message;
}
function respond(data,ack){
  if(delivered||!state||!popup||data?.type!=='ym-naver-result'||data.state!==state)return;
  delivered=true;
  try{ack({type:'ym-naver-received',state})}catch{}
  const ok=!data.error&&typeof data.code==='string'&&data.code.length>0&&data.code.length<=2048;
  parentWindow.postMessage({type:'ym-naver-result',state,...(ok?{code:data.code}:{error:true})},staffOrigin);
  status.textContent='로그인 결과를 운영진 출석 창에 전달하고 있습니다.';
}
function receive(event){
  const data=event.data;
  if(event.origin===staffOrigin&&event.source===parentWindow){
    if(delivered&&data?.type==='ym-naver-received'&&data.state===state){
      finish('운영진 출석 창으로 돌아가세요.');window.close();
    }else if(!state&&data?.type==='ym-staff-begin'){
      href=validURL(data);
      if(!href)return finish('로그인 주소가 올바르지 않습니다. 운영진 출석 창에서 다시 시작하세요.');
      state=data.state;
      status.textContent='계속을 누르면 네이버 로그인 창이 열립니다.';
      go.disabled=false;
    }
  }else if(popup&&event.source===popup&&event.origin===location.origin){
    respond(data,msg=>popup.postMessage(msg,location.origin));
  }
}
go.onclick=()=>{
  if(!href||!state||delivered||go.disabled)return;
  if(parentWindow.closed)return finish('운영진 출석 창에서 다시 시작하세요.');
  popup=window.open('about:blank','_blank','popup,width=480,height=730');
  if(!popup){status.textContent='팝업을 허용한 뒤 다시 눌러 주세요.';return}
  go.disabled=true;
  try{
    channel=new BroadcastChannel('ym-naver-'+state);
    channel.onmessage=event=>respond(event.data,msg=>channel.postMessage(msg));
    popup.opener=null;
  }catch{}
  status.textContent='네이버에서 본인 계정으로 로그인해 주세요.';
  try{popup.location.replace(href)}catch{finish('로그인 창을 열 수 없습니다. 운영진 출석 창에서 다시 시작하세요.')}
};
document.getElementById('closeLogin').onclick=()=>{finish('취소했습니다.');window.close()};
window.addEventListener('pagehide',()=>finish('운영진 출석 창에서 다시 시작하세요.'),{once:true});
if(parentWindow&&window.top===window.self&&new URL('./naver.html',location.href).href===callback){
  window.addEventListener('message',receive);
  timeout=setTimeout(()=>finish('로그인 시간이 지났습니다. 운영진 출석 창에서 다시 시작하세요.'),180000);
  parentWindow.postMessage({type:'ym-staff-ready'},staffOrigin);
}else finish('운영진 출석 창에서 로그인을 시작하세요.');
