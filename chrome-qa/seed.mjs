// One-shot fixture setup in a new, disposable Chrome context.
// No face vectors are supplied here. The application must compute them.
import * as V from './vault.mjs?v=ym10';
import * as Drive from './drive.mjs?v=ym14';
import * as P from './models.mjs';
const result=document.querySelector('#result');
if(location.hostname!=='127.0.0.1'||await V.loadVault()||await Drive.loadLink()||await P.hasAssets())
  throw Error('Expected an unused loopback origin');
result.textContent='models';
await P.importModels(await (await fetch('/seed-models')).blob());
result.textContent='roster';
let roster=V.createGallery();
for(const name of ['가상회원가','가상회원나','가상회원다'])roster=V.addMember(roster,name);
const link=await Drive.pair(await (await fetch('/seed-link')).text());
await V.saveVault(roster);
await Drive.upload(link,'',roster);
await Drive.saveLink({...link,base:roster});
result.textContent='ready';
