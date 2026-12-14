import test from 'node:test';
import assert from 'node:assert/strict';
import {requireCurrentBase,assertWindowPair} from '../scripts/asset-window.mjs';
import {digest} from '../scripts/release/files.mjs';
import {validateManifest,MANIFEST_PATH} from '../scripts/lib/delivery-manifest.mjs';

const com='https://stefanzhang.com',cn='https://stefanzhang.cn';
const ref=body=>({bytes:body.length,sha256:digest(body)});
const windowName='_delivery/asset-window.json';
const files={[windowName]:ref('clock'),'_astro/index.12345678.js':ref('code'),'index.html':ref('home')};
const manifest=(origin,entries=files)=>JSON.stringify({schema:1,publicationOrigin:origin,canonicalOrigin:com,
  headersSHA256:digest('headers'),files:entries,routing:{redirects:[],attachments:[],queries:[]}});
const pkg=origin=>({config:{publicationOrigin:origin},assetBase:digest(manifest(origin)),
  files:{...files,[MANIFEST_PATH.slice(1)]:ref(manifest(origin,{...files,'next.html':ref('next')}))}});

test('CN identity remains the default, COM is only available by exact selection',()=>{
  assert.throws(()=>validateManifest(JSON.parse(manifest(com))));
  assert.throws(()=>validateManifest(JSON.parse(manifest(cn)),com));
  assert.throws(()=>validateManifest(JSON.parse(manifest('https://other.example')),'https://other.example'));
  assert.equal(validateManifest(JSON.parse(manifest(com)),com).publicationOrigin,com);
});

test('confirm pinned formal origin without credentials and allow only an exact retry or its original parent',async()=>{
  const called=[];
  const request=async(url,opt)=>{
    called.push(url);assert.equal(opt.redirect,'error');
    assert.deepEqual(Object.keys(opt.headers),['Cache-Control']);
    return new Response(manifest(new URL(url).origin));
  };
  await requireCurrentBase(pkg(com),{request});
  await requireCurrentBase(pkg(cn),{request,handoff:true});
  assert.deepEqual(called,[com+MANIFEST_PATH,cn+MANIFEST_PATH,com+MANIFEST_PATH]);
  const record=pkg(cn);
  record.assetBase=digest('a different parent');
  await assert.rejects(requireCurrentBase(record,{request}),/changed/);
  record.files[MANIFEST_PATH.slice(1)]=ref(manifest(cn));
  await requireCurrentBase(record,{request});
  await assert.rejects(requireCurrentBase(pkg('https://other.example'),{request}));
  await assert.rejects(requireCurrentBase(pkg(com),{request,handoff:true}));
  await assert.rejects(requireCurrentBase({...record,assetBase:null},{request}));
});

test('a stale COM retirement clock or mismatched assets veto the CN handoff',async()=>{
  for(const entry of [windowName,'_astro/index.12345678.js','_astro/extra.12345678.css']){
    const other={...files,[entry]:ref('unexpected')};
    assert.throws(()=>assertWindowPair(files,other));
    const request=async url=>new Response(url.startsWith(cn)?manifest(cn):manifest(com,other));
    await assert.rejects(requireCurrentBase(pkg(cn),{handoff:true,request}),/differs/);
  }
  assert.throws(()=>assertWindowPair({},{}));
  assertWindowPair(files,{...files,'index.html':ref('different per site')});
});
