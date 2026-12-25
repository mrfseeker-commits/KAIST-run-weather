// Synthetic setup in the isolated administrator preview only.
// Refuse any residual connection or data from outside this demo run.
async function demoBoot(){
  const text=await storageForDemo();
  const credential=await ownerCredential(text);
  const info=await fetch('/api/demo-init',{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',redirect:'error',credentials:'omit',body:JSON.stringify({token:credential.token})});
  if(!info.ok)throw Error('연습 서버의 최고관리자 파일을 확인하세요.');
  const {pair}=await info.json(),link=await Drive.pair(pair);
  const saved=await Drive.loadLink(),roster=await V.loadVault();
  if(saved||roster){
    if(!saved||!roster||saved.auth!==link.auth)throw Error('이전 연습 자료가 남아 있습니다. 새 연습용 프로필에서 실행하세요.');
  }else{
    const remote=await Drive.download(link,'');
    let g=remote.remote;
    if(!g){
      g=V.createGallery();
      for(const [i,name] of ['가상회원가','가상회원나','가상회원다'].entries()){
        g=V.addSample(g,name,Array.from({length:128},(_,j)=>Number(i===j)));
      }
      await Drive.upload(link,'',g);
    }
    await V.saveVault(g);await Drive.saveLink({...link,base:g});
  }
  await start();
}
