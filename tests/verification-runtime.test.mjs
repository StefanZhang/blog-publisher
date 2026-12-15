import test from 'node:test';
import assert from 'node:assert/strict';
import {resourceTimeoutMs, forEachConcurrent, forEachResource, cnReadLimit} from '../scripts/lib/verification-runtime.mjs';

test('resource deadlines follow sealed size and retain finite bounds', () => {
  assert.equal(resourceTimeoutMs(0), 20_000);
  assert.equal(resourceTimeoutMs(16_384), 21_000);
  assert.equal(resourceTimeoutMs(1_297_394), 100_000);
  assert.equal(resourceTimeoutMs(25 * 1024 * 1024), 180_000);
  for (const invalid of [-1, NaN, Infinity, 1.5, '10']) {
    assert.throws(() => resourceTimeoutMs(invalid), /Invalid sealed/);
  }
});

test('bounded parallel historical checks visit every case exactly once', async () => {
  const items = Array.from({length: 1117}, (_, i) => i);
  const visited = [], seen = new Set();
  let active = 0, peak = 0;
  await forEachConcurrent(items, 6, async value => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(seen.has(value), false);
    seen.add(value); visited.push(value); active--;
  });
  assert.equal(peak, 6);
  assert.equal(active, 0);
  assert.deepEqual(visited.sort((a, b) => a - b), items);
});

test('empty input makes no requests; request errors cannot become success', async () => {
  await forEachConcurrent([], 6, () => assert.fail('Unexpected request'));
  await assert.rejects(forEachConcurrent([1], 6, async () => { throw new Error('Network failure'); }), /Network failure/);
  await assert.rejects(forEachConcurrent([1], 0, () => {}), /Invalid concurrency/);
});

test('CN keeps ten readers at most, four for large files, and visits every entry once', async () => {
  assert.equal(cnReadLimit,10);
  for(const population of ['mixed','large','small','empty','other']){
    const cn=population!=='other',cutoff=256*1024;
    const items=Array.from({length:population==='empty'?0:4902},(_,i)=>
      [String(i),{bytes:population==='small'||(population==='mixed'&&i%4)?cutoff:cutoff+i+1}]);
    const seen=new Set(),large=[];
    let active=0,heavy=0,peak=0,peakLarge=0;
    await forEachResource(items,cn,async(entry,index)=>{
      assert.equal(entry,items[index]);assert.equal(entry[0],String(index));
      assert.ok(!seen.has(index));seen.add(index);
      const big=entry[1].bytes>cutoff;
      if(big){large.push(entry[1].bytes);peakLarge=Math.max(peakLarge,++heavy);}
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;if(big)heavy--;
    });
    assert.equal(seen.size,items.length);
    assert.equal(active,0);assert.equal(heavy,0);
    assert.equal(peak,({mixed:10,large:4,small:10,empty:0,other:6})[population]);
    if(cn){
      assert.ok(peakLarge<=4);
      assert.deepEqual(large,large.toSorted((a,b)=>b-a));
    }
  }
  await assert.rejects(forEachResource([['a',{bytes:7}]],true,async()=>{throw Error('bad transfer');}),/bad transfer/);
});
