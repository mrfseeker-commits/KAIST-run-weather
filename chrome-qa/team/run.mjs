import './prepare.mjs';
import {execFileSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('./',import.meta.url));
const [, ,command='test']=process.argv;
const files=['server','tests'].flatMap(dir=>readdirSync(dir).filter(x=>x.endsWith('.test.mjs')).sort().map(x=>dir+'/'+x));
if(command==='test'||command==='demo'){
  execFileSync(process.execPath,['--experimental-vm-modules','--test','--test-reporter=spec',...files],{cwd,stdio:'inherit'});
  if(command==='demo'){
    const {startDemo}=await import('./server/demo.mjs');
    const demo=await startDemo();
    console.log('연습용 최고관리자 주소  '+demo.owner+'\n관리자 인증 파일  '+demo.ownerFile+'\n운영진 주소  '+demo.staff);
    console.log('가상 자료만 사용하세요. 종료할 때는 Ctrl+C를 누르세요.');
    for(const e of ['SIGINT','SIGTERM'])process.once(e,()=>{demo.close();process.exit(0)});
  }
}else throw Error('node run.mjs test 또는 node run.mjs demo');
