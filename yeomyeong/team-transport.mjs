const messages={
  denied:'이 기기의 권한이 없거나 만료됐습니다. 최고관리자에게 새 초대를 요청하세요.',
  invalid:'연결 파일 또는 요청 형식이 맞지 않습니다.',
  conflict:'다른 기기에서 변경했습니다. 최신 명단을 다시 확인하세요.',
  pending:'최고관리자가 아직 명단을 보내지 않았습니다.',
  limit:'기기 수 또는 공유 명단 크기 제한을 확인하세요.',
  storage:'기기 보관함을 열 수 없습니다. 기존 자료는 그대로 두고 브라우저 설정을 확인하세요.',
  offline:'서버 연결을 확인할 수 없습니다. 인터넷 연결 후 다시 시도하세요.',
  changed:'점검 중 원본이 바뀌었거나 동기화가 끝나지 않았습니다. 전송을 보류했습니다.',
  internal:'서버에서 작업을 완료하지 못했습니다. 잠시 후 다시 시도하세요.'
};
export const error=code=>Object.assign(Error(messages[code]||messages.internal),{code});
export function ensure(ok,code='invalid'){if(!ok)throw error(code)}
export const hex=(value,n=64)=>typeof value==='string'&&value.length===n&&/^[a-f0-9]+$/.test(value);
export async function request(body){
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),body.op==='publish'||body.op==='inbox'?45000:15000);
  let result;
  try{
    const response=await fetch('https://yeomyeong-team.hulkhogun.chatgpt.site/api/team',{method:'POST',mode:'cors',cache:'no-store',credentials:'omit',
      redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:ctrl.signal});
    if(!response.ok&&![400,401,403,409,413,429].includes(response.status))throw Error();
    result=await response.json();
  }catch{throw error('offline')}finally{clearTimeout(timer)}
  if(result?.ok!==true)throw error(Object.hasOwn(messages,result?.code)?result.code:'internal');
  return result;
}
export function parse(text,keys){
  ensure(typeof text==='string'&&text.length<1024);
  let data;try{data=JSON.parse(text)}catch{throw error('invalid')}
  ensure(data&&Object.keys(data).length===keys.length&&keys.every(k=>Object.hasOwn(data,k)));
  return data;
}
