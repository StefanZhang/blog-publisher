import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedDelivery } from '../scripts/lib/verified-delivery.mjs';

for (const target of ['cn','com']) {
  test(target+' formal proof is bound to the exact attempt, coverage and public manifest',()=>{
    const base='https://stefanzhang.'+target;
    const run={head_sha:'c'.repeat(40),id:42,run_attempt:2};
    const manifest={bytes:90,sha256:'b'.repeat(64)};
    const record={sourceCommit:run.head_sha,artifactHash:'d'.repeat(64),config:{publicationOrigin:base},
      files:{'index.html':{},'_headers':{},'_delivery/manifest.json':manifest},migrationGaps:[]};
    const proof={schema:1,base,kind:'remote',scope:'full',passed:true,releaseHash:record.artifactHash,
      filesChecked:2,legacyUrlsChecked:100,failures:[],verifiedAt:new Date().toISOString()};
    const result=verifiedDelivery(proof,record,run,100);
    assert.equal(result.sourceRun,'42');
    assert.equal(result.sourceAttempt,2);
    assert.deepEqual(result.manifest,{path:'/_delivery/manifest.json',...manifest});
    for(const change of [{filesChecked:1},{scope:'static'},{legacyUrlsChecked:1},{failures:['failed']},
      {releaseHash:'f'.repeat(64)},{base:'https://example.org'},{verifiedAt:'2020-01-01T00:00:00Z'}])
      assert.throws(()=>verifiedDelivery({...proof,...change},record,run,100));
    for(const change of [{run_attempt:0},{id:null},{head_sha:'a'.repeat(40)}])
      assert.throws(()=>verifiedDelivery(proof,record,{...run,...change},100));
    for(const change of [{migrationGaps:['gap']},{files:{'index.html':{}}}])
      assert.throws(()=>verifiedDelivery(proof,{...record,...change},run,100));
  });
}
