// A finite transfer budget, separate from the complete target/workflow budget.
// The floor covers connection latency; sealed bytes add time at 16 KiB/s.
export function resourceTimeoutMs(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Invalid sealed resource size');
  return Math.min(180_000, 20_000 + Math.ceil(bytes / 16_384) * 1000);
}

export async function forEachConcurrent(items, limit, visit) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid concurrency limit');
  let next = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (next < items.length) {
      const index = next++;
      await visit(items[index], index);
    }
  }));
}

// Only the overseas CN acceptance path gets extra short-request slots.
// Keep large transfers below the old six-request ceiling. They start early,
// with the longest first, and their slots can finish any remaining small files.
export const cnReadLimit=10;
export async function forEachResource(entries,cn,visit) {
  if(!cn)return forEachConcurrent(entries,6,visit);
  const heavy=[],light=[];
  entries.forEach((item,index)=>(item[1].bytes>256*1024?heavy:light).push(index));
  heavy.sort((a,b)=>entries[b][1].bytes-entries[a][1].bytes);
  let big=0,small=0;
  await Promise.all(Array.from({length:cnReadLimit},async (_,lane)=>{
    while(true){
      const index=lane<4&&big<heavy.length?heavy[big++]:light[small++];
      if(index===undefined)return;
      await visit(entries[index],index);
    }
  }));
}
