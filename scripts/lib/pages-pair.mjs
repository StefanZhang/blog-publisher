import {createHash} from 'node:crypto';
import {verificationTarget} from '../release/target-policy.mjs';
import {MANIFEST_PATH,LIMITS} from './delivery-manifest.mjs';

export function pagesPair(fixed,input,config,{local,full}){
  const alias=verificationTarget(input,config);
  if(local||full||fixed.kind!=='pages'||!/^[a-f0-9]{8,32}\./.test(fixed.base.hostname)||
     !['https://release-preview.stefanzhang-com.pages.dev','https://stefanzhang-com.pages.dev'].includes(alias.base.origin)||
     (alias.base.hostname==='stefanzhang-com.pages.dev'&&config.publicationOrigin!=='https://stefanzhang.com'))
    throw Error('Expected a fixed Pages deployment and its reviewed alias for static verification');
  return alias;
}

// A movable alias may still point at the preceding upload. Read it before and
// after the entire pair, in addition to its normal full file and header checks.
export async function checkAliasManifest(alias,record,request=fetch){
  const expected=record.files[MANIFEST_PATH.slice(1)];
  if(!Number.isSafeInteger(expected?.bytes)||expected.bytes<1||expected.bytes>LIMITS.manifestBytes)
    throw Error('Missing or oversized alias manifest binding');
  const response=await request(new URL(MANIFEST_PATH,alias.base),{
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)
  });
  if(response.status!==200||!response.body){
    await response.body?.cancel();
    throw Error('Pages alias manifest unavailable, HTTP '+response.status);
  }
  const hash=createHash('sha256');
  let size=0;
  for await(const chunk of response.body){
    size+=chunk.length;
    if(size>expected.bytes)throw Error('Pages alias manifest exceeds sealed length');
    hash.update(chunk);
  }
  if(size!==expected.bytes||hash.digest('hex')!==expected.sha256)throw Error('Pages alias manifest differs from sealed package');
}
