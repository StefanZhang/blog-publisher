import {channel} from 'node:diagnostics_channel';

const sends = channel('undici:client:sendHeaders');

function times(samples) {
  if (!samples.length) return null;
  samples.sort((a,b)=>a-b);
  const p = n=>Math.round(samples[Math.ceil(n*samples.length/100)-1]);
  return {p50:p(50), p95:p(95), p99:p(99), max:p(100)};
}

// Each formal origin runs in its own process. Count connections actually used,
// not TCP opens: the preceding phase can already have warm connections.
// Do not keep request data, headers, socket addresses or response bodies.
export async function observeReads(target, scan) {
  if (target.kind!=='publication') {
    await scan(fetch, ()=>{});
    return;
  }
  const seen = new WeakSet(), headers = [], elapsed = [];
  const status = {'2xx':0, '3xx':0, '4xx':0, '5xx':0, other:0};
  let requests=0, sent=0, connections=0, noHeaders=0;
  function onSend(event) {
    if (event?.request?.origin!==target.base.origin || !event.socket || typeof event.socket!=='object') return;
    sent++;
    if (!seen.has(event.socket)) { seen.add(event.socket); connections++; }
  }
  async function read(url, options) {
    requests++;
    const start = performance.now();
    try {
      const response = await fetch(url, options);
      headers.push(performance.now()-start);
      const key = Math.floor(response.status/100)+'xx';
      status[Object.hasOwn(status,key)?key:'other']++;
      return response;
    } catch (error) { noHeaders++; throw error; }
  }
  sends.subscribe(onSend);
  try { await scan(read, ms=>elapsed.push(ms)); }
  finally { sends.unsubscribe(onSend); }
  return {
    requests, sent, connections:sent?connections:null, status, noHeaders,
    headersMs:times(headers), items:elapsed.length, itemMs:times(elapsed)
  };
}
