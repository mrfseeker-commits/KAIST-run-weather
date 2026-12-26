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
