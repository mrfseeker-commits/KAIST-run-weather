const office=ownerUI({
  boot:start,sync:()=>runSync(link,false,true),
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
