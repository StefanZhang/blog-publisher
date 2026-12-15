import {digest} from '../release/files.mjs';

// This is only a lookup key. The receiver also requires the exact successful
// main verifier and attempt. A matching name from an unrelated run is inert.
export function retentionMarker(trusted,record,online,attempt) {
  if(online.scope!=='dual-online'||!online.formalCOMVerified)return null;
  const {deploymentID:id,payload:p}=trusted;
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(attempt)||attempt<1||
     !online.passed||online.failures.length||!online.services.passed||
     online.sourceCommit!==p.sourceCommit||online.controllerRun!==p.controllerRun||
     record.sourceCommit!==p.sourceCommit||record.artifactHash!==p.artifactHash||
     !/^[a-f0-9]{64}$/.test(record.assetBase))throw Error('Incomplete retention binding');
  for (const key of ['com','cn']) {
    const t=online.targets[key];
    if(t?.base!=='https://stefanzhang.'+key||t.kind!=='remote'||t.scope!=='full'||
       !t.passed||t.failures.length||t.sourceCommit!==p.sourceCommit||
       (key==='cn'&&(t.releaseHash!==p.artifactHash||t.manifest.sha256!==p.manifest.sha256||t.sourceRun!==p.sourceRun)))
      throw Error('Unverified retention target');
  }
  const identity=[id,p.controllerRun,p.controllerAttempt,p.controllerCommit,p.sourceCommit,p.sourceRun,
    p.artifactHash,p.manifest.sha256,record.assetBase,attempt];
  return 'hk-accepted-'+digest(JSON.stringify(identity));
}
