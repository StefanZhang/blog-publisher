import {execFile} from 'node:child_process';

// Each visitor owns its package and receipt directory. Never return a partial
// result or write diagnostics while a sibling still has an open output file.
export async function forTargets(targets, visit) {
  const results=await Promise.allSettled(targets.map(async key=>visit(key)));
  const failure=results.find(result=>result.status==='rejected');
  if(failure)throw failure.reason;
}

export function verifySite(release,base,full,timeout) {
  return new Promise((resolve,reject)=>{
    execFile(process.execPath,['scripts/release/verify.mjs',release,'--base',base,...(full?['--full']:[])],
      {timeout,maxBuffer:2*1024*1024,env:{PATH:process.env.PATH,LANG:'C.UTF-8'}},error=>{
        if(!error)return resolve();
        // The child may emit private paths or provider responses. Keep those out of logs.
        const reason=error.killed?'timeout or output limit':Number.isInteger(error.code)?'exit '+error.code:'process error';
        reject(Error('Trusted online verification failed ('+reason+')'));
      });
  });
}
