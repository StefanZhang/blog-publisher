import {setTimeout as wait} from 'node:timers/promises';
import {forEachConcurrent} from './verification-runtime.mjs';

// Pages can acknowledge a new fixed URL before attachment Worker routes
// consistently redirect. Never retry a failed acceptance or a formal domain.
export async function waitForAttachmentRoutes(base,routes,cases,{request=fetch,pause=wait,log=console.log,progress={}}={}){
  if(!/^https:\/\/[a-f0-9]{8,32}\.stefanzhang-com\.pages\.dev$/.test(base.origin))throw Error('Expected a fixed Pages deployment');
  if(routes.version!==1||!Array.isArray(routes.include)||!Array.isArray(routes.exclude)||
     !routes.include.length||!routes.include.every(name=>/^\/[^*]+\*$/.test(name)))throw Error('Unexpected attachment routing');
  const paths=cases.filter(c=>routes.include.some(rule=>c.url.startsWith(rule.slice(0,-1)))&&!routes.exclude.includes(c.url));
  if(!paths.length||paths.length>1000||paths.some(c=>new URL(c.url,base).origin!==base.origin||
     !c.target.startsWith('/wp-content/uploads/')||new URL(c.target,base).origin!==base.origin))
    throw Error('Unexpected attachment cases');
  const started=performance.now(),deadline=AbortSignal.timeout(120000);
  let stable=0;
  const observations=[];
  // Keep counts only, even when a request aborts before the first complete pass.
  Object.assign(progress,{paths:paths.length,pendingByPass:observations});
  for(let pass=1;pass<=6;pass++){
    // Six fast all-404 rounds could exhaust the probes in ~50s of a 120s budget.
    // Keep the early recheck, then leave enough time for late route propagation.
    if(pass>1)await pause(pass===2&&!stable?10000:20000,undefined,{signal:deadline});
    let missing=0;
    await forEachConcurrent(paths,6,async c=>{
      const response=await request(new URL(c.url,base),{redirect:'manual',cache:'no-store',
        signal:AbortSignal.any([deadline,AbortSignal.timeout(15000)])});
      await response.body?.cancel();
      if(response.status===404){missing++;return;}
      const location=response.headers.get('location');
      if(response.status!==301||!location)throw Error('Attachment readiness expected a permanent redirect, HTTP '+response.status);
      const next=new URL(location,base);
      if(next.origin!==base.origin||next.username||next.password||next.search||next.hash||
         decodeURIComponent(next.pathname)!==decodeURIComponent(c.target))throw Error('Attachment readiness target mismatch');
    });
    deadline.throwIfAborted();
    observations.push(missing);
    log('Pages attachment readiness pass '+pass+': '+(paths.length-missing)+'/'+paths.length+' exact 301, '+missing+' pending');
    stable=missing?0:stable+1;
    if(stable===2)return {paths:paths.length,pendingByPass:observations,durationMs:Math.round(performance.now()-started)};
  }
  throw Error('Attachment routes did not stabilize. No full verification receipt issued');
}
