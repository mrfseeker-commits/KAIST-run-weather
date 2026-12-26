  await owner.click('#issue');
  await visible(owner,'#deviceList','초대 대기');
  await owner.locator('#inviteLink').waitFor({state:'visible'});
  const link=await owner.inputValue('#inviteLink');
  check(link.startsWith(lab.staff+'#ym1=')&&link.length===lab.staff.length+181);
  await owner.bringToFront();
  await owner.context().grantPermissions(['clipboard-write','clipboard-read']);
  await owner.click('#copyLink');await visible(owner,'#teamMsg','복사했습니다');
  check(await owner.evaluate(async url=>(await navigator.clipboard.readText())===url,link));
  const embedded=await visit('staff','Mozilla/5.0 (Linux; Android 17; wv) KAKAOTALK/11');
  await visible(embedded,'#teamState','최고관리자에게');
  await embedded.goto(link);
  await visible(embedded,'#joinInfo','카톡 안에서는');
  check(embedded.url()===lab.staff&&await embedded.locator('#redeem').isHidden());
  await embedded.context().close();
  console.log('PASS clipboard and Kakao UA handoff without registration');
  let downloads=0,redeems=0,leaks=0;
  staff.on('request',req=>{
    if(req.url().includes('ym1=')||(req.postData()||'').includes(link.slice(-80,-16)))leaks++;
    if(req.url()===lab.staff+'api/team'&&req.method()==='POST'&&req.postDataJSON().op==='redeem')redeems++;
  });
  await staff.route(lab.staff+'models/*.bin',async route=>{
    downloads++;
    if(downloads===1)return route.fulfill({status:503,body:''});
    if(downloads===2){
      const buf=await (await import('node:fs/promises')).readFile(lab.models);
      buf[buf.length-1]^=1;
      return route.fulfill({status:200,body:buf,contentType:'application/octet-stream'});
    }
    return route.fallback();
  });
  await staff.goto(link.slice(0,-1)+(link.endsWith('a')?'b':'a'));
  await visible(staff,'#joinInfo','손상');
  await staff.goto('about:blank');await staff.goto(link);
  await staff.locator('#redeem').waitFor({state:'visible'});
  check(staff.url()===lab.staff&&redeems===0&&downloads===0);
  await staff.click('#redeem');await state(staff,2);
  for(let n=1;n<=2;n++){
    await staff.locator('#retryModel').waitFor({state:'visible'});
    check(downloads===n&&await staff.locator('#workspace').isHidden());
    await staff.click('#retryModel');
  }
  await staff.locator('#workspace').waitFor({state:'visible',timeout:90000});
  check(downloads===3&&redeems===1&&leaks===0);
  console.log('PASS bad link, preview, scrub, 503, corrupt model, retry without re-enrollment');
  await staff.reload();await state(staff,2);
  await staff.locator('#workspace').waitFor({state:'visible'});
  check(downloads===3&&redeems===1&&leaks===0);
  const second=await visit('staff');
  await visible(second,'#teamState','최고관리자에게');
  await second.goto(link);
  await second.click('#redeem');
  await visible(second,'#teamState','권한이 없거나');
  check(await second.locator('#workspace').isHidden());
  await second.context().close();
  await owner.click('#reloadDevices');
  await visible(owner,'#deviceList','사용 중 · 2판');
  check(await owner.inputValue('#inviteLink')==='');
}

