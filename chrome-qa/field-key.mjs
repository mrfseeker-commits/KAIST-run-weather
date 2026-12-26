// The public record contains only a digest bound to a one-job test profile.
// Its two independent random values remain in the disposable runner for this job.
import {createHash,randomBytes} from 'node:crypto';
import {appendFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const hex=()=>randomBytes(32).toString('hex');
const sha=x=>createHash('sha256').update(x).digest('hex');
const secret=hex(),cap=hex(),verifier=sha(sha('ym-owner-auth/v1/'+secret));
const ref=sha(cap+':'+verifier);
writeFileSync(join(process.env.RUNNER_TEMP,'field-fixture.json'),JSON.stringify({cap,secret,verifier}),{mode:0o600,flag:'wx'});
writeFileSync(join(process.env.RUNNER_TEMP,'field-checksum.txt'),ref+'\n');
appendFileSync(process.env.GITHUB_OUTPUT,'ref='+ref+'\n');
