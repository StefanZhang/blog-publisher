import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inventory,rootHash,atomicJson} from '../scripts/release/files.mjs';
import {verificationTarget} from '../scripts/release/target-policy.mjs';
import {pagesPair,checkAliasManifest} from '../scripts/lib/pages-pair.mjs';
import {readFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync(new URL('../policy.json',import.meta.url))).config;
const fixed='https://f0123456.stefanzhang-com.pages.dev',alias='https://release-preview.stefanzhang-com.pages.dev',project='https://stefanzhang-com.pages.dev';
const cli=fileURLToPath(new URL('../scripts/release/verify.mjs',import.meta.url));
const manifest='_delivery/manifest.json';
test('only the exact static fixed + alias combination is eligible',()=>{
  const target=verificationTarget(fixed,cfg);
  assert.equal(pagesPair(target,alias,cfg,{}).base.origin,alias);
  const com={...cfg,publicationOrigin:'https://stefanzhang.com'};
  assert.equal(pagesPair(verificationTarget(fixed,com),project,com,{}).base.origin,project);
  for(const input of [fixed,project,'https://other.stefanzhang-com.pages.dev','https://stefanzhang.cn',alias+'/path',alias+'.invalid'])
    assert.throws(()=>pagesPair(target,input,cfg,{}));
  for(const opts of [{full:true},{local:true}]) assert.throws(()=>pagesPair(target,alias,cfg,opts));
  assert.throws(()=>pagesPair(verificationTarget(alias,cfg),alias,cfg,{}));
});
test('paired diagnostics retain only explicit report paths for both sealed packages',async()=>{
  const workflow=await fs.readFile(new URL('../.github/workflows/publish-content.yml',import.meta.url),'utf8');
  const reports=workflow.split('name: dual-http-diagnostics')[1].split('if-no-files-found:')[0].trim();
  assert.deepEqual(reports.split('\n').map(s=>s.trim()),['path: |',...['cn','com'].flatMap(t=>
    ['pages-preflight-failure','verified-fixed','verified-static','verified-full'].map(f=>'.work/'+t+'/release/'+f+'.json'))]);
});
test('alias preflight rejects missing, long, truncated and wrong bodies',async()=>{
  const target=verificationTarget(alias,cfg),record={files:{[manifest]:{bytes:3,sha256:'0'.repeat(64)}}};
  await assert.rejects(checkAliasManifest(target,{files:{}}),/binding/);
  for(const [status,body] of [[404,'old'],[200,'long'],[200,'xx'],[200,'bad']]){
    await assert.rejects(checkAliasManifest(target,record,async (url,opts)=>{
      assert.equal(url.href,alias+'/'+manifest);
      assert.equal(opts.redirect,'error');assert.equal(opts.cache,'no-store');
      return new Response(body,{status});
    }),/alias manifest/);
  }
});

// Skip only the synthetic readiness delay. Real fetch is never called.
const mock=`
import timers from 'node:timers/promises';
import {syncBuiltinESMExports} from 'node:module';
import {appendFileSync} from 'node:fs';
timers.setTimeout=async millis=>{if(millis!==20000&&!(mode==='pending'&&millis===10000))throw Error('unexpected wait')};
syncBuiltinESMExports();
const events=process.env.CALLS,mode=process.env.FAIL;
let manifests=0,active=0,release;
const both=new Promise(resolve=>{release=resolve;});
const headers={'content-security-policy':"img-src 'self' data:; object-src 'none'",'x-content-type-options':'nosniff','content-type':'text/html'};
globalThis.fetch=async input=>{
  const url=new URL(input),isAlias=url.origin==='${alias}';
  appendFileSync(events,url.href+'\\n');
  if(url.pathname==='/attachment/1'){
    if(mode==='pending')return new Response('private response',{status:404});
    if(mode==='http')return new Response('private response',{status:503});
    if(mode==='timeout')throw new DOMException('private response','TimeoutError');
    if(mode==='target')return new Response(null,{status:301,headers:{location:'https://private.invalid/secret'}});
    return new Response('',{status:301,headers:{location:'/wp-content/uploads/img.png'}});
  }
  if(url.pathname==='/wp-content/uploads/img.png')return new Response('ok');
  if(url.pathname.startsWith('/__release_missing_'))return new Response('missing',{status:404});
  if(url.pathname==='/_delivery/manifest.json'){
    if(isAlias)manifests++;
    const changed=isAlias&&((mode==='move'&&manifests===3)||(mode==='stale'&&manifests===1));
    return new Response(changed?'OLD':'NEW',{headers});
  }
  if(url.pathname==='/'){
    if(++active===2)release();
    await both;
    return new Response(mode===(isAlias?'alias':'fixed')?'broke':'index',{headers});
  }
  throw Error('Unplanned request');
};
`;
test('real CLI overlaps reads, keeps two complete proofs and blocks either failure or an alias drift',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'verify-pages-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await fs.mkdir(path.join(dir,'site/_delivery'),{recursive:true});
  await fs.writeFile(path.join(dir,'site',manifest),'NEW');
  await fs.writeFile(path.join(dir,'site/index.html'),'index');
  await atomicJson(path.join(dir,'site/_routes.json'),{version:1,include:['/attachment/*'],exclude:[]});
  await atomicJson(path.join(dir,'legacy-urls.json'),[{url:'/attachment/1',target:'/wp-content/uploads/img.png'}]);
  const files=await inventory(path.join(dir,'site'));
  await atomicJson(path.join(dir,'release.json'),{schema:1,artifactHash:rootHash(files),files,config:cfg,migrationGaps:[]});
  const preload=path.join(dir,'preload.mjs'),calls=path.join(dir,'calls');
  await fs.writeFile(preload,mock);
  const diagnostic=path.join(dir,'pages-preflight-failure.json');
  for(const fail of ['pending','http','timeout','target','stale','none','fixed','alias','move']){
    await fs.writeFile(calls,'');
    const r=spawnSync(process.execPath,['--import',preload,cli,dir,'--base',fixed,'--paired',alias],{
      encoding:'utf8',timeout:6000,env:{...process.env,CALLS:calls,FAIL:fail}
    });
    assert.equal(r.status,fail==='none'?0:1,r.stderr);
    const hits=(await fs.readFile(calls,'utf8')).trim().split('\n');
    if(['pending','http','timeout','target','stale','move'].includes(fail)){
      const raw=await fs.readFile(diagnostic,'utf8'),info=JSON.parse(raw);
      assert.doesNotMatch(raw,/private|secret|\/attachment\/|\/wp-content\//);
      assert.ok(Number.isSafeInteger(info.elapsedMs)&&info.elapsedMs>=0);
      const manifestFailure=fail==='stale'||fail==='move';
      assert.deepEqual(info,{schema:1,phase:fail==='stale'?'alias-before':fail==='move'?'alias-after':'attachments',
        reason:manifestFailure?'manifest':fail,status:fail==='http'?503:null,paths:1,
        pendingByPass:manifestFailure?[0,0]:fail==='pending'?Array(6).fill(1):[],elapsedMs:info.elapsedMs,fixed});
      await fs.unlink(diagnostic);
      if(!manifestFailure){
        assert.deepEqual(hits,Array(fail==='pending'?6:1).fill(fixed+'/attachment/1'));
        for(const name of ['verified-fixed.json','verified-static.json'])await assert.rejects(fs.stat(path.join(dir,name)),{code:'ENOENT'});
        continue;
      }
    } else await assert.rejects(fs.stat(diagnostic),{code:'ENOENT'});
    assert.deepEqual(hits.slice(0,3),[fixed+'/attachment/1',fixed+'/attachment/1',alias+'/'+manifest]);
    if(fail==='stale'){assert.equal(hits.length,3);continue;}
    assert.equal(hits.at(-1),alias+'/'+manifest);
    for(const [name,base] of [['fixed',fixed],['alias',alias]]){
      const receipt=JSON.parse(await fs.readFile(path.join(dir,name==='fixed'?'verified-fixed.json':'verified-static.json')));
      assert.equal(receipt.base,base);assert.equal(receipt.passed,fail!==name);
      assert.equal(receipt.filesChecked,2);assert.equal(receipt.legacyUrlsChecked,1);
      assert.equal(hits.filter(url=>url===base+'/').length,1);
      assert.equal(hits.filter(url=>url===base+'/wp-content/uploads/img.png').length,1);
    }
  }
});
