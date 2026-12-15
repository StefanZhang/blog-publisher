import test from 'node:test';
import assert from 'node:assert/strict';
import {forTargets,verifySite} from '../scripts/lib/independent-targets.mjs';
import {createHash} from 'node:crypto';
import {sourceStage} from '../scripts/source-stage.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('independent checks overlap, drain both on failure, and never promote a partial pair',async()=>{
  for (const bad of ['cn','com',null]) {
    const start=[],done=[];
    const p=forTargets(['cn','com'],async key=>{
      start.push(key);
      if(key===bad)throw Error('blocked '+key);
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(start,['cn','com']);
      done.push(key);
    });
    if(bad)await assert.rejects(p,new RegExp('blocked '+bad));
    else await p;
    assert.deepEqual(done,['cn','com'].filter(k=>k!==bad));
  }
  const reads=[];
  await forTargets(['cn'],async k=>reads.push(k));
  assert.deepEqual(reads,['cn']);
});

test('a nonzero or timed out verifier cannot pass and its private output is never exposed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'hidden-release-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const timeout of [10000,1]){
    await assert.rejects(verifySite(dir,'https://stefanzhang.cn',true,timeout),error=>
      /^Trusted online verification failed \((exit [1-9]\d*|timeout or output limit)\)$/.test(error.message));
  }
});

test('every pinned blob is checked at the specified commit before reading a release',async()=>{
  const sha='a'.repeat(40);
  const hashes=Object.fromEntries(Array.from({length:8},(_,i)=>['script'+i,createHash('sha256').update('ok').digest('hex')]));
  for (const mismatch of [false,true]) {
    let active=0,peak=0,reads=0;
    const names=[];
    const {download}=sourceStage({
      root:'/unused',readToken:'fixture',policy:{sourceRepo:'owner/site',sourceFileHashes:hashes},
      request:async url=>{
        if(!url.includes('/contents/')){
          reads++;
          assert.equal(active,0);
          throw Error('archive boundary');
        }
        const u=new URL(url);
        assert.equal(u.search,'?ref='+sha);
        const key=u.pathname.split('/').pop();
        names.push(key);
        peak=Math.max(peak,++active);
        await new Promise(resolve=>setImmediate(resolve));
        active--;
        const bytes=mismatch&&key==='script7'?'changed':'ok';
        return Response.json({encoding:'base64',content:Buffer.from(bytes).toString('base64')});
      }
    });
    await assert.rejects(download({id:77,run_attempt:1,head_sha:sha}),mismatch?/toolchain changed/:/archive boundary/);
    assert.equal(reads,mismatch?0:1);
    assert.deepEqual(names.sort(),Object.keys(hashes));
    assert.equal(peak,3);
  }
});
