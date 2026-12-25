import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const root=fileURLToPath(new URL('./',import.meta.url));
const manifest=JSON.parse(readFileSync(resolve(root,'sources.json'),'utf8'));
const input=process.argv.find(s=>s.startsWith('--source='))?.slice(9);
const git=process.argv.find(s=>s.startsWith('--git='))?.slice(6);
const hash=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
if(Number(process.versions.node.split('.')[0])<24)throw Error('Node.js 24 이상이 필요합니다.');
async function load(file){
  const dest=resolve(root,'inputs',file.path);
  if(!/^yeomyeong\/[a-z0-9.-]+$/.test(file.path))throw Error('예상하지 못한 소스 경로');
  if(existsSync(dest)){
    if(hash(readFileSync(dest))!==file.sha)throw Error('수정된 파일을 덮어쓰지 않습니다. '+file.path);
    return;
  }
  let data;
  if(input)data=readFileSync(resolve(input,file.path));
  else if(git)data=execFileSync('git',['-C',resolve(git),'cat-file','blob',manifest.sha+':'+file.path]);
  else{
    const url='https://raw.githubusercontent.com/mrfseeker-commits/run/'+manifest.sha+'/'+file.path;
    const response=await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw Error('공개 소스 다운로드 실패 '+file.path);
    data=Buffer.from(await response.arrayBuffer());
  }
  if(hash(data)!==file.sha)throw Error('지정한 버전과 파일이 다릅니다. '+file.path);
  mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,data,{flag:'wx'});
}
for(let i=0;i<manifest.files.length;i+=4)await Promise.all(manifest.files.slice(i,i+4).map(load));
await import('./build.mjs');
console.log('확인한 공개 앱 소스 '+manifest.files.length+'개 · 분리된 작업본 생성 완료');
