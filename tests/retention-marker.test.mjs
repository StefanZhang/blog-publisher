import assert from 'node:assert/strict';
import test from 'node:test';
import {retentionMarker} from '../scripts/lib/retention-marker.mjs';
import {digest} from '../scripts/release/files.mjs';
const h='a'.repeat(64),base='b'.repeat(64),commit='d'.repeat(40);
const payload={sourceCommit:commit,sourceRun:'123',artifactHash:h,controllerRun:'456',controllerAttempt:1,
  controllerCommit:'c'.repeat(40),manifest:{sha256:'e'.repeat(64)}};
const trusted={deploymentID:100,payload},record={sourceCommit:commit,artifactHash:h,assetBase:base};
const target={kind:'remote',scope:'full',passed:true,sourceCommit:commit,failures:[]};
const proof={sourceCommit:commit,controllerRun:'456',scope:'dual-online',formalCOMVerified:true,
  services:{passed:true},passed:true,failures:[],targets:{cn:{...target,base:'https://stefanzhang.cn',
    releaseHash:h,manifest:payload.manifest,sourceRun:'123'},com:{...target,base:'https://stefanzhang.com'}}};
test('retention digest binds controller, parent, exact release and independent attempt',()=>{
  const marker=retentionMarker(trusted,record,proof,2);
  assert.equal(marker,'hk-accepted-'+digest(JSON.stringify([100,'456',1,'c'.repeat(40),commit,'123',h,'e'.repeat(64),base,2])));
  assert.notEqual(marker,retentionMarker(trusted,record,proof,3));
  assert.notEqual(marker,retentionMarker(trusted,{...record,assetBase:h},proof,2));
  assert.equal(null,retentionMarker(trusted,record,{...proof,scope:'maintenance-cn-online'},2));
  assert.equal(null,retentionMarker(trusted,record,{...proof,formalCOMVerified:false},2));
});
test('installation alone, partial acceptance, preview, mismatched or failed proof cannot retire a copy',()=>{
  for(const mutate of [o=>o.failures.push({}),o=>o.passed=false,o=>o.targets.cn.releaseHash=base,
    o=>o.targets.com.base='https://example.org',o=>o.targets.cn.scope='static',o=>o.targets.cn.manifest.sha256=base,
    o=>o.services.passed=false,o=>o.targets.com.passed=false,o=>o.controllerRun='777']){
    const p=structuredClone(proof);mutate(p);
    assert.throws(()=>retentionMarker(trusted,record,p,1));
  }
});
