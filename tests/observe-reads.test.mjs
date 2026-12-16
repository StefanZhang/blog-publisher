import {test} from 'node:test';
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
import {observeReads} from '../scripts/lib/observe-reads.mjs';

const sends = channel('undici:client:sendHeaders');
const target = {kind:'publication',base:new URL('https://fixture.invalid')};

test('counts reused sockets once per phase and emits only aggregate observations',async t=>{
  const requests=[], socket={}, token='fixture-must-not-be-logged';
  const send = (s,origin=target.base.origin)=>sends.publish({request:{origin},socket:s,headers:token});
  t.mock.method(globalThis,'fetch', async (url,opts)=>{
    requests.push([url,opts]);
    send(socket);
    return new Response(token,{status:requests.length===1?301:200});
  });
  const options={redirect:'manual'};
  const summary=await observeReads(target,async (read,done)=>{
    send(socket,'https://elsewhere.invalid');
    send(null);
    await read(token,options);
    await read(token,options);
    send({},'https://elsewhere.invalid');
    for(let i=100;i>=1;i--) done(i);
  });
  assert.deepEqual(requests,[[token,options],[token,options]]);
  assert.equal(summary.sent,2);
  assert.equal(summary.connections,1);
  assert.deepEqual(summary.status,{'2xx':1,'3xx':1,'4xx':0,'5xx':0,other:0});
  assert.deepEqual(summary.itemMs,{p50:50,p95:95,p99:99,max:100});
  assert.ok(summary.headersMs.p50>=0);
  assert.doesNotMatch(JSON.stringify(summary),/fixture|invalid|logged/);
  const next=await observeReads(target,async read=>{await read(token);send({});});
  assert.equal(next.connections,2);
  assert.equal(next.requests,1);
  assert.equal(next.sent,2);
  assert.equal(next.itemMs,null);
});

test('no fabricated socket data, no swallowed exceptions or lingering subscriptions',async t=>{
  const error=new Error('test transport error'), prior=sends.hasSubscribers;
  t.mock.method(globalThis,'fetch', async ()=>{throw error;});
  const result=await observeReads(target,async read=>assert.rejects(read('fixture'),e=>e===error));
  assert.equal(result.noHeaders,1);
  assert.equal(result.headersMs,null);
  assert.equal(result.connections,null);
  await assert.rejects(observeReads(target,read=>read('fixture')),e=>e===error);
  assert.equal(sends.hasSubscribers,prior);
  for(const kind of ['local','pages']) {
    assert.equal(await observeReads({kind},async read=>assert.equal(read,fetch)),undefined);
  }
});
