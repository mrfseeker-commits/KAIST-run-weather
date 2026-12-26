// Execute only in the disposable QA checkout.
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const patch=(source,dest,from,to)=>{
  const s=readFileSync(source,'utf8');assert.equal(s.split(from).length,2,from);
  writeFileSync(dest,s.replace(from,()=>to));
};
execFileSync(process.execPath,['edge/owner/build.mjs'],{stdio:'inherit'});
patch('lab.mjs','edge-lab.mjs','    return {owner:origins.owner',`    app=await (await import('./edge/edge-lab.mjs')).edgeApplication(app,origins,ownerFile);
    return {owner:origins.owner`);
patch('runner.mjs','edge-runner.mjs',"await import('./lab.mjs')","await import('./edge-lab.mjs')");
patch('edge-runner.mjs','edge-runner.mjs','if(u.origin!==url.origin||u.username',`const teamAPI=!staff&&u.origin===local(lab.staff).origin&&u.pathname==='/api/team';
    if((u.origin!==url.origin&&!teamAPI)||u.username`);
