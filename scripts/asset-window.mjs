import {isDeepStrictEqual as same} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {digest} from './release/files.mjs';
import {MANIFEST_PATH, LIMITS, validateManifest} from './lib/delivery-manifest.mjs';

const com='https://stefanzhang.com',cn='https://stefanzhang.cn';
const ledger='_delivery/asset-window.json';
const inventory=files=>Object.fromEntries(Object.entries(files).filter(([key])=>
  key===ledger||(/^_astro\//.test(key)&&/\.(?:js|css)$/.test(key))));
export function assertWindowPair(left,right){
  if(!left?.[ledger]||!same(inventory(left),inventory(right)))throw Error('Cross-site JS/CSS or retirement set differs');
}

async function live(origin,request){
  for(let i=0;;i++){
    try{
      const response=await request(origin+MANIFEST_PATH,{redirect:'error',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(30000)});
      if(response.status!==200)throw Error('Cannot verify current site manifest');
      const parts=[];let size=0;
      for await(const chunk of response.body){
        size+=chunk.length;
        if(size>LIMITS.manifestBytes)throw Error('Current manifest exceeds budget');
        parts.push(chunk);
      }
      const bytes=Buffer.concat(parts);
      const manifest=validateManifest(JSON.parse(bytes),origin);
      return {hash:digest(bytes),files:manifest.files};
    }catch(error){
      if(i>=2)throw error;
      await wait(1500*(i+1));
    }
  }
}

// A retry of the exact same package is allowed. An intervening publication
// requires fresh inputs, never an overlay on top of a sealed artifact.
export async function requireCurrentBase(record,{handoff=false,request=fetch}={}){
  const target=record.config.publicationOrigin;
  if(![com,cn].includes(target)||(handoff&&target!==cn)||!record.files[ledger]||
     !/^[a-f0-9]{64}$/.test(record.assetBase))throw Error('Missing reviewed asset-window baseline');
  const {hash}=await live(target,request);
  if(hash!==record.assetBase&&hash!==record.files[MANIFEST_PATH.slice(1)]?.sha256)
    throw Error('Live release changed since pinning, rebuild from the verified pair');
  if(handoff)assertWindowPair(record.files,(await live(com,request)).files);
}
