import test from 'node:test';import assert from 'node:assert/strict';
import {contentChange,codeIdentity,assertContentTree,assertMergeApproval,assertPair,assertAutoContext,assertRemoteCoverage,readSourceTree} from '../scripts/content-policy.mjs';
import {assertReadinessApproval} from '../scripts/content-readiness.mjs';
const sha=c=>c.repeat(40),hash=c=>c.repeat(64);
const file=(path,c='a',mode='100644')=>({path,sha:sha(c),mode,type:'blob'});
const tree=files=>({truncated:false,tree:files});
const base=tree([file('package.json'),file('src/content/posts/701.md'),file('assets/uploads/2025/01/a.jpg')]);
const policy={baselineCommit:sha('b'),codeTreeSHA256:codeIdentity(base),merger:'StefanZhang',mergerId:10293941};
const run={id:1,run_attempt:1,head_sha:sha('c')};
const proof=()=>({schema:1,sourceRepo:'StefanZhang/stefans_blog',sourceCommit:run.head_sha,sourceRun:'1',sourceAttempt:1,boundaryCommit:policy.baselineCommit,chain:[{commit:sha('c'),parent:sha('b'),pr:20,mergedAt:'2026-11-02T00:00:00Z',merger:{login:'StefanZhang',id:10293941,type:'User'},files:[{filename:'src/content/posts/701.md',status:'modified'}]}]});
test('new source names must also fit the worker IDs and source image pipeline',()=>{
 const add=filename=>contentChange({filename,status:'added'});
 for(const name of ['src/content/posts/1.md','src/content/posts/12345678901234567890.md',
    'src/content/notes/note-01.md','src/content/notes/note-1234567890.md',
    'assets/uploads/2026/new.PNG','assets/uploads/cover.webp','assets/uploads/cover.gif'])assert.equal(add(name),true,name);
 for(const name of ['src/content/posts/0.md','src/content/posts/123456789012345678901.md',
    'src/content/notes/note-1.md','src/content/notes/note-12345678901.md','assets/uploads/new.avif',
    'assets/uploads/diagram.svg','scripts/check-authoring.mjs','src/lib/search.ts'])assert.equal(add(name),false,name);
});
test('content tree permits edited text and new raster sources, never a new route or workflow',()=>{
 const next=tree([file('package.json'),file('src/content/posts/701.md','d'),file('assets/uploads/2025/01/a.jpg'),file('assets/uploads/2026/11/new.webp')]);
 assert.doesNotThrow(()=>assertContentTree(base,next,policy));
 for(const path of ['src/pages/index.astro','.github/workflows/deploy.yml','package-lock.json','assets/uploads/payload.svg'])assert.throws(()=>assertContentTree(base,tree([...next.tree,file(path)]),policy));
 assert.throws(()=>assertContentTree(base,tree([...base.tree.slice(1)]),policy));
});
test('historical routes/images, symlinks, executable uploads and truncated trees fail closed',()=>{
 for(const next of [tree(base.tree.slice(0,2)),tree([base.tree[0],base.tree[1],file('assets/uploads/2025/01/a.jpg','e')]),tree([...base.tree,file('assets/uploads/x.png','a','120000')]),tree([...base.tree,file('src/content/posts/9999.md','a','100755')]),{...base,truncated:true}])assert.throws(()=>assertContentTree(base,next,policy));
 for(const f of [{filename:'src/content/posts/701.md',status:'removed'},{filename:'assets/uploads/x.png',status:'modified'},{filename:'src/content/posts/701.md',status:'renamed',previous_filename:'src/content/posts/99.md'}])assert.equal(contentChange(f),false);
});
test('only the authorized account merge chain and exact CI run authorize content publishing',()=>{
 assert.doesNotThrow(()=>assertMergeApproval(proof(),run,policy));
 for(const mutate of [p=>p.chain[0].merger.id++,p=>p.chain[0].merger.type='Bot',p=>p.chain[0].parent=sha('e'),p=>p.sourceAttempt++,p=>p.chain[0].files.push({filename:'scripts/publish.mjs',status:'added'}),p=>p.chain=[],p=>p.boundaryCommit=sha('f')]){const p=proof();mutate(p);assert.throws(()=>assertMergeApproval(p,run,policy));}
});
test('coalesced merges must form an unbroken approved first-parent chain',()=>{
 const p=proof();p.chain[0].parent=sha('d');p.chain.push({...p.chain[0],commit:sha('d'),parent:sha('b'),pr:19});assert.doesNotThrow(()=>assertMergeApproval(p,run,policy));
 p.chain[1].merger={login:'other',id:5,type:'User'};assert.throws(()=>assertMergeApproval(p,run,policy));
});
test('paired packages require one source and identical ID sets',()=>{
 const cn={sourceCommit:sha('a'),contentIds:['701','note-01'],config:{publicationOrigin:'https://stefanzhang.cn'}};
 const com={...cn,contentIds:['note-01','701'],config:{publicationOrigin:'https://stefanzhang.com'}};assert.doesNotThrow(()=>assertPair(cn,com));assert.throws(()=>assertPair(cn,{...com,sourceCommit:sha('b')}));assert.throws(()=>assertPair(cn,{...com,contentIds:['701']}));
});
test('resolve the source tree from the exact Git commit in both publication and readiness',async()=>{
 const commit={sha:sha('b'),tree:{sha:sha('e')}},result={...base,sha:sha('e')};
 const api=async path=>({
  ['git/commits/'+sha('b')]:commit,
  ['git/trees/'+sha('e')+'?recursive=1']:result,
 })[path];
 assert.equal(await readSourceTree(api,sha('b')),result);
 result.sha=sha('f');await assert.rejects(readSourceTree(api,sha('b')),/tree mismatch/);
 commit.sha=sha('c');await assert.rejects(readSourceTree(api,sha('b')),/tree identity/);
});

const css='src/styles/test.css',route='src/pages/list/[...page].astro',client='src/client/test/overlay.ts';
const uiBase=tree([...base.tree,file(css),file(route)]);
const uiPolicy={...policy,codeTreeSHA256:codeIdentity(uiBase)};
const change=(filename,c='d',status='modified')=>({filename,sha:sha(c),status});
function uiProof(files) {
 const p=proof(),link=p.chain[0];
 Object.assign(link,{author:{...link.merger},headRepo:p.sourceRepo,head:sha('f'),files});
 return p;
}
test('authorized UI, client and mixed PRs bind blob IDs including dynamic pages and nested components',()=>{
 const names=['src/styles/theme/night.css','src/components/Read/Heading.astro',client,'src/client/test.js'];
 const next=tree([...base.tree,file(css,'d'),file(route,'d'),...names.map(name=>file(name,'e'))]);
 const source=assertContentTree(uiBase,next,uiPolicy);
 const p=uiProof([change(css),change(route),...names.map(name=>change(name,'e','added')),change('src/content/posts/701.md','a')]);
 for(const check of [assertMergeApproval,assertReadinessApproval]) {
  assert.doesNotThrow(()=>check(p,run,uiPolicy,source));
  assert.throws(()=>check(p,run,uiPolicy));
  assert.throws(()=>check(proof(),run,uiPolicy,source));
  for(const mutate of [
   l=>l.author.id++,l=>l.author.type='Bot',l=>l.author.login='other',l=>delete l.author,
   l=>l.headRepo='other/repo',l=>l.head='fake',l=>l.files[0].sha=sha('e'),l=>delete l.files.at(-1).sha,
   l=>l.files[0].previous_filename=route,l=>l.files[0].status='removed',l=>l.files[0].status='added',
   l=>l.files[2].status='modified',l=>l.files.splice(1,1),l=>l.files.push(change('src/client/extra.ts','e','added')),
   l=>l.files.push(change('public/_headers')),
  ]) {
   const invalid=structuredClone(p);mutate(invalid.chain[0]);
   assert.throws(()=>check(invalid,run,uiPolicy,source));
  }
 }
});
test('the pinned baseline protects all previous UI paths and forbids new routes, privileged code or special files',()=>{
 const edited=tree([...base.tree,file(css,'d'),file(route)]);
 assert.throws(()=>assertContentTree(edited,edited,uiPolicy),/baseline/);
 assert.throws(()=>assertContentTree(uiBase,tree([...base.tree,file(route)]),uiPolicy),/deleted/);
 for(const path of ['src/pages/new.astro','src/layouts/BaseLayout.astro','src/lib/reading.ts','src/pages/new.ts',
  'src/client/test.json','src/components/../hack.astro','src/client/.hidden.js','src/lib/posts.ts',
  'public/_worker.js','workers/demo.ts','scripts/test.js','tests/test.mjs','src/data/site.ts','astro.config.mjs']){
  assert.throws(()=>assertContentTree(uiBase,tree([...uiBase.tree,file(path)]),uiPolicy),path);
 }
 for(const mode of ['100755','120000','160000'])assert.throws(()=>assertContentTree(uiBase,tree([...uiBase.tree,file(client,'d',mode)]),uiPolicy));
});
test('coalesced PRs use the newest blob per UI path, even across content-only merges',()=>{
 const source=assertContentTree(uiBase,tree([...uiBase.tree,file(client,'d')]),uiPolicy);
 const p=proof(),newest=uiProof([change(client)]).chain[0],first=uiProof([change(client,'e','added')]).chain[0];
 p.chain[0].parent=sha('d');
 p.chain.push({...newest,pr:19,commit:sha('d'),parent:sha('e')},{...first,pr:18,commit:sha('e')});
 assert.doesNotThrow(()=>assertMergeApproval(p,run,uiPolicy,source));
 p.chain[1].files[0].sha=sha('e');
 assert.throws(()=>assertMergeApproval(p,run,uiPolicy,source),/Git tree/);
});
test('both archives must match actual article and note IDs before any Worker update',()=>{
 const source=assertContentTree(base,tree([...base.tree,file('src/content/notes/note-01.md')]),policy);
 const cn={sourceCommit:sha('a'),config:{publicationOrigin:'https://stefanzhang.cn'}};
 const com={sourceCommit:sha('a'),config:{publicationOrigin:'https://stefanzhang.com'}};
 const check=contentIds=>assertPair({...cn,contentIds},{...com,contentIds},source);
 assert.doesNotThrow(()=>check(['note-01','701']));
 for(const ids of [['701'],['701','note-01','999'],['701','701'],[]])assert.throws(()=>check(ids),/Git tree/);
});
test('automatic entry rejects arbitrary workflows, branches and events',()=>{
 const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'StefanZhang/blog-publisher',GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW_REF:'StefanZhang/blog-publisher/.github/workflows/publish-content.yml@refs/heads/main',GITHUB_EVENT_NAME:'schedule',GITHUB_SHA:sha('a'),GITHUB_RUN_ID:'5',GITHUB_JOB:'publish'};assert.doesNotThrow(()=>assertAutoContext(env));for(const [k,v] of [['GITHUB_REF','refs/heads/evil'],['GITHUB_EVENT_NAME','pull_request'],['GITHUB_JOB','other'],['GITHUB_WORKFLOW_REF','elsewhere']])assert.throws(()=>assertAutoContext({...env,[k]:v}));
});
test('remote acceptance must cover exact bytes and historical route count',()=>{
 const record={artifactHash:hash('a'),files:{'index.html':{},'_headers':{},'_redirects':{},'_worker.js':{},'_routes.json':{}}};const base='https://stefanzhang.cn';const p={passed:true,kind:'remote',base,releaseHash:record.artifactHash,failures:[],filesChecked:1,legacyUrlsChecked:728,verifiedAt:new Date().toISOString()};assert.doesNotThrow(()=>assertRemoteCoverage(p,record,base,728));for(const update of [{filesChecked:0},{filesChecked:3},{legacyUrlsChecked:1},{failures:['x']},{releaseHash:hash('b')},{verifiedAt:'2000-01-01'}])assert.throws(()=>assertRemoteCoverage({...p,...update},record,base,728));
});
