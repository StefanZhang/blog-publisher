import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {digest} from './release/files.mjs';

export const SERVICE_RECEIPT_MAX_AGE_MS = 15 * 60 * 1000;
const VERSION = '2.10.1';
export const CAPTCHA_BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// Official fixed 2.10.1 image assets, independently fetched 2026-11-02.
export const ARTALK_ASSETS = Object.freeze([
  Object.freeze({path:'/dist/Artalk.js',mime:'text/javascript',bytes:200645,sha256:'a3bd0da1ac0a23f2d56deb72bc84be1b8940381df1765aeb508334f78f6034d0'}),
  Object.freeze({path:'/dist/Artalk.css',mime:'text/css',bytes:37735,sha256:'6838d478de7fdc090b3c44a495a1ec07d48e415bbf520cdfb1ed44b352026b76'}),
]);
const ORIGINS = ['https://stefanzhang.com','https://stefanzhang.cn','https://release-preview.stefanzhang-com.pages.dev'];
const ENDPOINTS = {likes:'https://likes.stefanzhang.com',artalk:'https://comments.stefanzhang.com'};
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const sameKeys = (value, keys) => object(value) && isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());
const count = value => Number.isSafeInteger(value) && value >= 0;
const identity = values => ({count:values.length,sha256:digest(JSON.stringify(values))});
const unique = values => [...new Set(values)].sort();

export function serviceInventory(record, policy, pageKeys) {
  if (record.config?.canonicalOrigin !== ORIGINS[0] || !ORIGINS.slice(0,2).includes(record.config.publicationOrigin) || record.config.publicationOrigin !== policy.config.publicationOrigin ||
      policy.previewOrigin !== ORIGINS[2] || record.config.likesApi !== ENDPOINTS.likes || record.config.artalkServer !== ENDPOINTS.artalk)
    throw Error('Services require the exact reviewed publication and service origins');
  if (!Array.isArray(record.contentIds) || !record.contentIds.length || record.contentIds.length > 20000 ||
      record.contentIds.some(id => typeof id !== 'string' || !/^(?:[1-9]\d*|note-\d+)$/.test(id)) ||
      new Set(record.contentIds).size !== record.contentIds.length) throw Error('Invalid sealed content IDs');
  if (!Array.isArray(pageKeys) || !pageKeys.length || pageKeys.length > 20000 ||
      pageKeys.some(key => typeof key !== 'string' || !/^\/(?:[A-Za-z0-9_-]+\/)*(?:#[A-Za-z0-9_-]+)?$/.test(key)))
    throw Error('Invalid sealed comment page keys');
  return {ids:unique(record.contentIds),pageKeys:unique(pageKeys),origins:[...ORIGINS],endpoints:{...ENDPOINTS}};
}

// Read data, never import or execute anything from the sealed site. The current
// template emits quoted attributes on section elements; fail closed on drift.
export async function readCommentPageKeys(release, record) {
  const keys=[];
  for (const name of Object.keys(record.files).filter(name => name.endsWith('.html'))) {
    if (name.startsWith('/') || name.split('/').some(part => part === '..') || name.includes('\\')) throw Error('Unsafe sealed HTML path');
    const html=await fs.readFile(path.join(release,'site',name),'utf8');
    for (const tag of html.matchAll(/<section\b[^>]*>/gi)) {
      if (!/\sdata-comments(?:\s|=|>)/.test(tag[0])) continue;
      const match=tag[0].match(/\sdata-page-key=(?:"([^"]*)"|'([^']*)')/);
      if (!match) throw Error('Missing sealed comment page key');
      keys.push(match[1] ?? match[2]);
    }
  }
  return unique(keys);
}

function binding(record, policy, env, pageKeys) {
  const inventory=serviceInventory(record,policy,pageKeys);
  return {schema:1,scope:'read-only-services',artifactHash:record.artifactHash,sourceCommit:record.sourceCommit,
    sourceRun:env.SOURCE_RUN,controllerRun:env.GITHUB_RUN_ID,controllerAttempt:Number(env.GITHUB_RUN_ATTEMPT),controllerCommit:env.GITHUB_SHA,
    configSHA256:digest(JSON.stringify(record.config)),contentIds:identity(inventory.ids),pageKeys:identity(inventory.pageKeys),
    origins:inventory.origins,endpoints:inventory.endpoints,artalkVersion:VERSION};
}
function expectedChecks(inventory) {
  return {workerHealth:3,workerCounts:3*2*Math.ceil(inventory.ids.length/100),artalkConfig:3,artalkAssets:3*ARTALK_ASSETS.length,artalkCaptchaHTML:1,artalkPages:3*inventory.pageKeys.length};
}

function validCommentList(comments, pageKey) {
  if (!Array.isArray(comments)) return false;
  const ids=new Set();
  for (const comment of comments) {
    if (!object(comment) || !Number.isSafeInteger(comment.id) || comment.id<1 || ids.has(comment.id) ||
        !count(comment.rid) || typeof comment.visible!=='boolean' ||
        comment.page_key!==pageKey || comment.site_name!=='stefanzhang.com') return false;
    ids.add(comment.id);
  }
  // Artalk 2.10.1 applies limit=1 before adding a missing direct parent in
  // flat mode. CookComment marks the selected row visible; only the appended
  // parent is invisible. This is not recursive and pinned rows only affect sort.
  const selected=comments.filter(comment=>comment.visible);
  if (!comments.length) return true;
  if (selected.length!==1) return false;
  return comments.every(comment=>comment.visible || comment.id===selected[0].rid);
}

export function assertServicesReceipt(receipt, {record,policy,env,pageKeys,now=Date.now()}) {
  const expected=binding(record,policy,env,pageKeys);
  if (!sameKeys(receipt,[...Object.keys(expected),'startedAt','verifiedAt','passed','checks','failures']) ||
      Object.entries(expected).some(([key,value])=>!isDeepStrictEqual(receipt[key],value)) ||
      receipt.passed !== true || !isDeepStrictEqual(receipt.failures,[]) ||
      !isDeepStrictEqual(receipt.checks,expectedChecks(serviceInventory(record,policy,pageKeys)))) throw Error('Services receipt identity or coverage mismatch');
  const start=Date.parse(receipt.startedAt),end=Date.parse(receipt.verifiedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start>end || end>now || now-start>SERVICE_RECEIPT_MAX_AGE_MS)
    throw Error('Services receipt is expired or has invalid timestamps');
  return receipt;
}

class ServiceError extends Error { constructor(code) { super(code); this.code=code; } }
export async function verifyArtalkAsset(response, asset) {
  if (response.status !== 200) throw new ServiceError('http-'+response.status);
  const mime=(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (mime!==asset.mime) throw new ServiceError('artalk-asset-mime');
  const reader=response.body?.getReader();
  if (!reader) throw new ServiceError('empty-body');
  let size=0;const chunks=[];
  try {
    while(true) { const {done,value}=await reader.read();if(done)break;size+=value.length;
      if(size>asset.bytes){await reader.cancel();throw new ServiceError('artalk-asset-size');}chunks.push(value); }
  } catch(error) { throw error instanceof ServiceError ? error : new ServiceError('network-or-timeout'); }
  if(size!==asset.bytes)throw new ServiceError('artalk-asset-size');
  if(digest(Buffer.concat(chunks))!==asset.sha256)throw new ServiceError('artalk-asset-sha256');
}

// GET returns the fixed Turnstile template. Reading these bytes does not execute
// its script, create a challenge, POST /verify or change comments/PV/limiter state.
export async function verifyArtalkCaptchaHTML(response) {
  if(response.status!==200)throw new ServiceError('http-'+response.status);
  if(!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type')||''))throw new ServiceError('captcha-html-mime');
  if(response.headers.get('cf-mitigated')==='challenge')throw new ServiceError('captcha-edge-challenge');
  const reader=response.body?.getReader();
  if(!reader)throw new ServiceError('empty-body');
  let size=0;const chunks=[];
  try {
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;
      if(size>64*1024){await reader.cancel();throw new ServiceError('captcha-html-size');}chunks.push(value);}
  }catch(error){throw error instanceof ServiceError?error:new ServiceError('network-or-timeout');}
  const html=Buffer.concat(chunks).toString('utf8');
  if(/rocket-loader|data-cf-settings|[\da-f]+-text\/javascript/i.test(html))throw new ServiceError('captcha-script-rewritten');
  if(/\/cdn-cgi\/challenge-platform\/|\b_cf_chl_opt\b/i.test(html))throw new ServiceError('captcha-edge-challenge');
  // Check the two executable scripts of the pinned template, not merely an HTML
  // 200 or the word "Turnstile" on a Cloudflare challenge / fallback page.
  const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  const attr=(tag,name)=>{
    const match=tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,'i'));
    return match ? match[1]??match[2]??match[3] : undefined;
  };
  const executable=tag=>!attr(tag,'type')||/^(?:text|application)\/javascript$/i.test(attr(tag,'type'));
  const external=scripts.filter(([,tag])=>attr(tag,'src')==='https://challenges.cloudflare.com/turnstile/v0/api.js'&&executable(tag));
  const inline=scripts.filter(([,tag,body])=>!attr(tag,'src')&&executable(tag)&&
    /turnstile\.ready\s*\(/.test(body)&&/turnstile\.render\s*\(\s*['"]#container['"]/.test(body)&&
    /sitekey\s*:\s*['"][A-Za-z0-9_-]+['"]/.test(body)&&/fetch\s*\(\s*['"]\.\/verify['"]/.test(body)&&
    /method\s*:\s*['"]POST['"]/.test(body)&&/JSON\.stringify\s*\(\s*\{\s*value\s*:\s*token\s*\}\s*\)/.test(body));
  if(!/^\s*<!doctype html>/i.test(html)||!/<div\s+id=['"]container['"]\s*>/i.test(html)||external.length!==1||inline.length!==1)
    throw new ServiceError('captcha-template');
}

async function readJSON(fetchImpl, url, origin, timeoutMs) {
  let response;
  try { response=await fetchImpl(url,{method:'GET',redirect:'error',cache:'no-store',credentials:'omit',
    headers:{Accept:'application/json',Origin:origin},signal:AbortSignal.timeout(timeoutMs)}); }
  catch { throw new ServiceError('network-or-timeout'); }
  if (response.status !== 200) throw new ServiceError('http-'+response.status);
  if (response.headers.get('access-control-allow-origin') !== origin) throw new ServiceError('cors-origin');
  if (!/(?:^|,)\s*origin\s*(?:,|$)/i.test(response.headers.get('vary') || '')) throw new ServiceError('cors-vary');
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) throw new ServiceError('json-content-type');
  const reader=response.body?.getReader();
  if (!reader) throw new ServiceError('empty-body');
  let size=0;const chunks=[];
  try {
    while(true) { const {done,value}=await reader.read();if(done)break;size+=value.length;
      if(size>1024*1024){await reader.cancel();throw new ServiceError('body-limit');}chunks.push(value); }
  } catch(error) { throw error instanceof ServiceError ? error : new ServiceError('network-or-timeout'); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ServiceError('invalid-json'); }
}

// Keep origins sequential. Stop assigning work on the first failed read and
// let the other reader finish before returning a receipt or changing origin.
async function checkCommentPages(keys, validate) {
  const started=performance.now(),elapsed=[];
  let next=0,failure;
  async function worker() {
    try {
      while (!failure && next<keys.length) {
        const start=performance.now();
        await validate(keys[next++]);
        elapsed.push(performance.now()-start);
      }
    } catch (error) {
      failure??=error instanceof ServiceError ? error : new ServiceError('invalid-response');
    }
  }
  await Promise.all([worker(),worker()]);
  if (failure) throw failure;
  const wallMs=Math.round(performance.now()-started);
  elapsed.sort((a,b)=>a-b);
  return {pages:elapsed.length,wallMs,busyMs:Math.round(elapsed.reduce((sum,n)=>sum+n,0)),
    p95Ms:Math.round(elapsed[Math.ceil(elapsed.length*.95)-1]),maxMs:Math.round(elapsed.at(-1))};
}

export async function verifyServices({record,policy,env,pageKeys,fetchImpl=fetch,now=()=>Date.now(),timeoutMs=10000,assetVerifier=verifyArtalkAsset}) {
  const inventory=serviceInventory(record,policy,pageKeys),started=now();
  const receipt={...binding(record,policy,env,pageKeys),startedAt:new Date(started).toISOString(),verifiedAt:null,passed:false,
    checks:{workerHealth:0,workerCounts:0,artalkConfig:0,artalkAssets:0,artalkCaptchaHTML:0,artalkPages:0},failures:[]};
  let check='worker-health',origin=ORIGINS[0];
  const read=url=>{
    if(now()-started>5*60*1000)throw new ServiceError('total-time-limit');
    return readJSON(fetchImpl,url,origin,timeoutMs);
  };
  try {
    for (origin of inventory.origins) {
      check='worker-health';
      const health=await read(ENDPOINTS.likes+'/health');
      if(!object(health)||health.ok!==true||health.schema!=='atomic-views-v1')throw new ServiceError('worker-schema');
      receipt.checks.workerHealth++;
      for(const endpoint of ['likes','views'])for(let i=0;i<inventory.ids.length;i+=100) {
        check='worker-'+endpoint;const ids=inventory.ids.slice(i,i+100);
        const values=await read(ENDPOINTS.likes+'/api/'+endpoint+'?ids='+encodeURIComponent(ids.join(',')));
        if(!sameKeys(values,ids)||ids.some(id=>!count(values[id])))throw new ServiceError('worker-counts-or-missing-id');
        receipt.checks.workerCounts++;
      }
      check='artalk-config';
      const conf=await read(ENDPOINTS.artalk+'/api/v2/conf');
      if(!object(conf)||conf.version?.app!=='artalk'||conf.version.version!==VERSION||!object(conf.frontend_conf))throw new ServiceError('artalk-config');
      receipt.checks.artalkConfig++;
      for(const asset of ARTALK_ASSETS) {
        check='artalk-asset';
        if(now()-started>5*60*1000)throw new ServiceError('total-time-limit');
        let response;
        try { response=await fetchImpl(ENDPOINTS.artalk+asset.path,{method:'GET',redirect:'error',cache:'no-store',credentials:'omit',
          headers:{Accept:asset.mime,Origin:origin},signal:AbortSignal.timeout(timeoutMs)}); }
        catch { throw new ServiceError('network-or-timeout'); }
        if(response.headers.get('access-control-allow-origin')!==origin)throw new ServiceError('cors-origin');
        if(!/(?:^|,)\s*origin\s*(?:,|$)/i.test(response.headers.get('vary')||''))throw new ServiceError('cors-vary');
        await assetVerifier(response,asset);
        receipt.checks.artalkAssets++;
      }
      // v2.10.1 comment_list.go uses FindPage; absent pages are constructed but
      // never saved. Do not use /pages/fetch, which creates pages/increments PV.
      check='artalk-page';
      const timings=await checkCommentPages(inventory.pageKeys,async pageKey=>{
        const query=new URLSearchParams({site_name:'stefanzhang.com',page_key:pageKey,limit:'1',flat_mode:'true'});
        const data=await read(ENDPOINTS.artalk+'/api/v2/comments?'+query);
        if(!object(data)||!validCommentList(data.comments,pageKey)||!count(data.count)||!count(data.roots_count)||
           data.count<data.comments.length||data.roots_count>data.count||data.page?.key!==pageKey||data.page?.site_name!=='stefanzhang.com')
          throw new ServiceError('artalk-page');
        receipt.checks.artalkPages++;
      });
      // Aggregates only, in fixed origin order. Timing is not acceptance evidence.
      if (env.GITHUB_ACTIONS==='true') console.error('Comment list timings (ms)',JSON.stringify(timings));
    }
    // Match iframe navigation: no Origin/credentials and no script execution.
    // Accept is deliberately text/html; a default Node request missed this drift.
    check='artalk-captcha-html';origin=ENDPOINTS.artalk;
    if(now()-started>5*60*1000)throw new ServiceError('total-time-limit');
    let response;
    try {response=await fetchImpl(ENDPOINTS.artalk+'/api/v2/captcha/',{method:'GET',redirect:'error',cache:'no-store',credentials:'omit',
      headers:{Accept:'text/html','User-Agent':CAPTCHA_BROWSER_UA},signal:AbortSignal.timeout(timeoutMs)});}
    catch {throw new ServiceError('network-or-timeout');}
    await verifyArtalkCaptchaHTML(response);
    receipt.checks.artalkCaptchaHTML++;
    receipt.passed=true;
  } catch(error) {
    // Never retain response bodies, comments, names, mail addresses or arbitrary
    // exception messages from the network in this public controller's logs.
    receipt.failures.push({check,origin,code:error instanceof ServiceError?error.code:'invalid-response'});
  }
  receipt.verifiedAt=new Date(now()).toISOString();
  return receipt;
}
