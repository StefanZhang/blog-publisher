// Single hosted measurement on this draft PR. Never merge this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {observeReads} from '../scripts/lib/observe-reads.mjs';
import {forEachConcurrent,cnReadLimit} from '../scripts/lib/verification-runtime.mjs';
import {validateManifest,LIMITS,MANIFEST_PATH} from '../scripts/lib/delivery-manifest.mjs';

const pin='bf37fd92f3a53177e91a9199888c61d82078ec799ca6a1d2db98bafd574999d3';
const base=new URL('https://stefanzhang.cn');
const target={kind:'publication',base};
const hash=b=>createHash('sha256').update(b).digest('hex');
const options=()=>({redirect:'manual',signal:AbortSignal.timeout(15000)});
const hosted=process.env.GITHUB_REPOSITORY==='StefanZhang/blog-publisher' &&
  process.env.GITHUB_EVENT_NAME==='pull_request' && process.env.GITHUB_HEAD_REF==='experiment/paired-legacy-reads';

async function bytes(response,limit){
  const chunks=[];let n=0;
  for await(const chunk of response.body){
    n+=chunk.byteLength;
    if(n>limit)throw Error('Size mismatch');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function manifest(){
  if(!hosted)return readFile(process.env.PAIRED_LOCAL_MANIFEST);
  const r=await fetch(new URL(MANIFEST_PATH,base),options());
  assert.equal(r.status,200);
  return bytes(r,LIMITS.manifestBytes);
}
function select(m){
  const groups=Array.from({length:8},()=>[]);
  for(const type of ['attachment_id','p']){
    const rules=m.routing.queries.filter(q=>q.parameter===type).map(q=>{
      const name=decodeURIComponent(q.target.slice(1))+(q.target.endsWith('/')?'index.html':'');
      const ref=m.files[name];
      if(!ref||ref.bytes>96*1024||q.target.includes('#'))return;
      return {q,ref};
    }).filter(Boolean).sort((a,b)=>a.ref.bytes-b.ref.bytes);
    const n=type==='p'?80:160;
    assert.ok(rules.length>=n);
    for(let i=0;i<n;i++)groups[i%8].push(rules[Math.floor((i+.5)*rules.length/n)]);
  }
  return groups.map(g=>g.sort((a,b)=>hash(a.q.target).localeCompare(hash(b.q.target))));
}
async function pair(read,{q,ref},drain){
  const r=await read(new URL('/?'+q.parameter+'='+q.value,base),options());
  if(r.status!==301||!r.headers.get('location'))throw Error('Unexpected redirect');
  const url=new URL(r.headers.get('location'),base);
  await r.body?.cancel();
  if(url.origin!==base.origin||url.username||url.password||url.search||url.hash||
    decodeURIComponent(url.pathname)!==decodeURIComponent(q.target))throw Error('Unexpected destination');
  const result=await read(url,options());
  if(result.status!==200)throw Error('Unexpected status');
  if(drain){
    const b=await bytes(result,ref.bytes);
    if(b.length!==ref.bytes||hash(b)!==ref.sha256)throw Error('Unexpected content');
  }else await result.body?.cancel();
}
test('paired paths, same running node, no production writes',{timeout:180000},async()=>{
  if(!hosted&&!process.env.PAIRED_LOCAL_MANIFEST)return;
  const data=await manifest();
  assert.equal(hash(data),pin);
  const groups=select(validateManifest(JSON.parse(data)));
  assert.equal(new Set(groups.flat().map(({q})=>q.parameter+q.value)).size,240);
  assert.equal(cnReadLimit,10);
  assert.ok(groups.every(g=>g.length===30));
  if(!hosted)return;
  let failed=false;
  for(const [i,group] of groups.entries()){
    const first=[false,true,true,false][i%4];
    for(const drain of [first,!first]){
      const start=performance.now();
      const report=await observeReads(target,(read,done)=>forEachConcurrent(group,cnReadLimit,async x=>{
        if(failed)return;
        const t=performance.now();
        try{await pair(read,x,drain);}catch{failed=true;}
        done(performance.now()-t);
      }));
      const ms=Math.round(performance.now()-start);
      if(failed)throw Error('Unexpected network, path or body result. Stopping the sample.');
      assert.equal(report.status['3xx'],30);assert.equal(report.status['2xx'],30);
      console.log('Paired GET',JSON.stringify({i,drain,ms,decoded:group.reduce((s,x)=>s+x.ref.bytes,0),...report}));
    }
  }
  assert.equal(hash(await manifest()),pin);
});
