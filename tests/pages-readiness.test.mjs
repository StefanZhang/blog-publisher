import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForAttachmentRoutes} from '../scripts/lib/pages-readiness.mjs';
const routes={version:1,include:['/105/*','/jpeg*'],exclude:['/105/']};
const base=new URL('https://0001cafe.stefanzhang-com.pages.dev');
const cases=[{url:'/105/logo',target:'/wp-content/uploads/logo.png'},{url:'/jpeg%e5%9b%be/',target:'/wp-content/uploads/图.png'},
  {url:'/105/',target:'/105/'},{url:'/post/',target:'/post/'}];
const opts={pause:async()=>{},log:()=>{}};

test('check the full attachment subset twice in a row, never follow a redirect',async()=>{
  const calls=[];
  const r=await waitForAttachmentRoutes(base,routes,cases,{...opts,request:async (url,config)=>{
    assert.equal(config.redirect,'manual');
    assert.equal(url.origin,base.origin);
    assert.equal(config.cache,'no-store');
    const item=cases.find(c=>c.url===url.pathname);
    calls.push(item.url);
    if(calls.length===3)return new Response(null,{status:404});
    return new Response(null,{status:301,headers:{location:encodeURI(item.target)}});
  }});
  assert.deepEqual(r.pendingByPass,[0,1,0,0]);assert.equal(r.paths,2);
  assert.deepEqual(calls,Array(4).fill(['/105/logo','/jpeg%e5%9b%be/']).flat());
});

test('delayed propagation can settle without increasing the pass count or retrying a failed check',async()=>{
  const times=[],progress={};
  let time=0;
  const check=await waitForAttachmentRoutes(base,routes,[cases[0]],{...opts,progress,
    pause:async(ms,_,{signal})=>{assert.ok(signal instanceof AbortSignal);time+=ms;},
    request:async()=>{
      times.push(time);
      if(time<60000)return new Response(null,{status:404});
      return new Response(null,{status:301,headers:{location:cases[0].target}});
    }});
  assert.deepEqual(times,[0,10000,30000,50000,70000,90000]);
  assert.deepEqual(check.pendingByPass,[1,1,1,1,0,0]);
  assert.deepEqual(progress,{paths:1,pendingByPass:[1,1,1,1,0,0]});
  const delays=[];
  await waitForAttachmentRoutes(base,routes,[cases[0]],{...opts,pause:async ms=>delays.push(ms),
    request:async()=>new Response(null,{status:301,headers:{location:cases[0].target}})});
  assert.deepEqual(delays,[20000]);
  const late={};let calls=0;
  await assert.rejects(waitForAttachmentRoutes(base,routes,[cases[0]],{...opts,progress:late,
    request:async()=>++calls<6?new Response(null,{status:404}):new Response(null,{status:301,headers:{location:cases[0].target}})}),
    /did not stabilize/);
  assert.deepEqual(late.pendingByPass,[1,1,1,1,1,0]);
});
test('persistent 404, wrong target, incorrect status and network errors block the full run',async()=>{
  for(const [status,location]of [[404,'/'],[500,'/'],[301,'https://elsewhere.invalid/'],[301,'/wrong'],[200,'/'],[302,cases[0].target]]){
    let calls=0;
    await assert.rejects(waitForAttachmentRoutes(base,routes,[cases[0]],{...opts,request:async()=>{
      calls++;return new Response('',{status,headers:{location}});
    }}));
    assert.equal(calls,status===404?6:1);
  }
  await assert.rejects(waitForAttachmentRoutes(base,routes,[cases[0]],{...opts,request:async()=>{throw Error('fetch failed');}}),/fetch failed/);
});
test('never run the extra probes on arbitrary hosts, formal sites, aliases or untrusted cases',async()=>{
  let count=0;const fetcher={...opts,request:async()=>{count++;throw Error('unexpected request');}};
  for(const url of ['https://stefanzhang.com','https://stefanzhang.cn','https://release-preview.stefanzhang-com.pages.dev','https://example.net'])
    await assert.rejects(waitForAttachmentRoutes(new URL(url),routes,cases,fetcher),/fixed Pages/);
  await assert.rejects(waitForAttachmentRoutes(base,routes,[],fetcher),/cases/);
  await assert.rejects(waitForAttachmentRoutes(base,routes,[{...cases[0],target:'https://x.example/'}],fetcher),/cases/);
  await assert.rejects(waitForAttachmentRoutes(base,{...routes,include:['/*']},cases,fetcher),/routing/);
  assert.equal(count,0);
});
