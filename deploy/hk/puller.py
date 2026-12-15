#!/usr/bin/env python3
"""Anonymous, data-only .cn puller. No GitHub/Cloudflare/SSH credentials or package code execution."""
import concurrent.futures
import contextlib
import fcntl
import hashlib
import http.client
import json
import os
from os import statvfs
from pathlib import Path
import re
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import retention
from urllib.parse import urlsplit
from routing import (validate_manifest,generate_nginx,file_route,HEX64,MAX_MANIFEST,MAX_FILE,
                     MANIFEST_PATH,CANONICAL,PUBLICATION)

BASE=Path('/var/www/stefanzhang.cn')
REPO='StefanZhang/blog-publisher'
API='https://api.github.com/repos/'+REPO
WORKFLOW='.github/workflows/publish-preview.yml'
WORKFLOWS={WORKFLOW,'.github/workflows/publish-content.yml'}
TEST_COMMAND=['/usr/bin/sudo','-n','/usr/sbin/nginx','-t']
RELOAD_COMMAND=['/usr/bin/sudo','-n','/usr/bin/systemctl','reload','nginx.service']

def sha(data):return hashlib.sha256(data).hexdigest()
def exact_keys(v,ks):return isinstance(v,dict) and set(v)==set(ks)
def number(v):return isinstance(v,str) and re.fullmatch(r'[1-9][0-9]*',v) is not None
def integer(v):return type(v) is int and v>0

def json_data(data):
    def unique(pairs):
        out={}
        for k,v in pairs:
            if k in out:raise ValueError('Duplicate JSON key')
            out[k]=v
        return out
    return json.loads(data,object_pairs_hook=unique)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

class Fetcher:
    def __init__(self):
        self.opener=urllib.request.build_opener(NoRedirect())
        self.resume_at=0
        self.github_calls=0
        self.github_remaining=None

    def preview_hint(self):
        # The shared alias can wake the poller, never supply a receipt or a file.
        url='https://release-preview.stefanzhang-com.pages.dev/'+MANIFEST_PATH
        req=urllib.request.Request(url,method='HEAD',headers={
            'User-Agent':'StefanBlog-CN-Puller/1','Accept-Encoding':'identity','Cache-Control':'no-cache'})
        try:
            with self.opener.open(req,timeout=4) as response:
                tag=response.headers.get('ETag','')
                if response.status==200 and re.fullmatch(r'"[a-f0-9]{32}"',tag):
                    return sha(tag.encode('ascii'))
        except urllib.error.HTTPError as error:
            error.close()
        except (OSError,http.client.HTTPException,ValueError):
            pass  # A missing, stale or unusable hint cannot stop reconciliation.
        return None

    def rate_window(self,headers,limited=False):
        # Persist only the reset deadline, never raw headers or response bodies.
        # The journal can show how much of the shared IP quota remains.
        now=int(time.time())
        remaining=headers.get('X-RateLimit-Remaining','')
        reset=headers.get('X-RateLimit-Reset','')
        retry=headers.get('Retry-After','')
        if retry.isdecimal():self.resume_at=max(self.resume_at,now+int(retry)+1)
        self.github_remaining=int(remaining) if remaining.isdecimal() else None
        if self.github_remaining is not None and self.github_remaining<=6:
            reset_at=int(reset) if reset.isdecimal() else 0
            self.resume_at=max(self.resume_at,reset_at+1 if reset_at>now else now+300)
        if limited and not self.resume_at:self.resume_at=now+300

    @staticmethod
    def allowed(url):
        u=urlsplit(url)
        if u.scheme!='https' or u.username or u.password or u.port or u.fragment:raise ValueError('Unsafe fetch URL')
        if u.hostname=='api.github.com' and u.path.startswith('/repos/'+REPO+'/'):return
        if re.fullmatch(r'[a-f0-9]{8,32}\.stefanzhang-com\.pages\.dev',u.hostname or '') and not u.query:return
        raise ValueError('Untrusted fetch origin')
    def response(self,url):
        self.allowed(url)
        req=urllib.request.Request(url,headers={'User-Agent':'StefanBlog-CN-Puller/1','Accept':'application/vnd.github+json' if url.startswith(API+'/') else '*/*','Accept-Encoding':'identity'})
        return self.opener.open(req,timeout=45)
    def get(self,url,limit):
        github=url.startswith(API+'/')
        if github and self.resume_at>time.time():raise RuntimeError('GitHub rate reserve reached; waiting for reset')
        if github:self.github_calls+=1
        try:response=self.response(url)
        except urllib.error.HTTPError as error:
            if github and error.code in (403,429):self.rate_window(error.headers,limited=True)
            error.close()
            raise
        with response as r:
            if github:self.rate_window(r.headers)
            if r.status!=200:raise ValueError('Unexpected HTTP '+str(r.status))
            data=r.read(limit+1)
            if len(data)>limit:raise ValueError('Response size limit')
            return data
    def download(self,url,dest,meta):
        count=0;digest=hashlib.sha256()
        with self.response(url) as r,open(dest,'xb') as out:
            if r.status!=200:raise ValueError('Unexpected asset HTTP '+str(r.status))
            while True:
                part=r.read(65536)
                if not part:break
                count+=len(part)
                if count>meta['bytes']:raise ValueError('Asset exceeds expected bytes')
                digest.update(part);out.write(part)
            out.flush();os.fsync(out.fileno())
        if count!=meta['bytes'] or digest.hexdigest()!=meta['sha256']:raise ValueError('Asset byte identity mismatch')
        os.chmod(dest,0o644)

def validate_payload(p):
    ks=['schema','artifactHash','sourceCommit','sourceRun','controllerRun','controllerAttempt','controllerCommit','deploymentURL','manifest','publicationOrigin','canonicalOrigin']
    if not exact_keys(p,ks) or p['schema']!=1 or not isinstance(p['artifactHash'],str) or not HEX64.fullmatch(p['artifactHash']) or not number(p['sourceRun']) or not number(p['controllerRun']) or not integer(p['controllerAttempt']) or p['publicationOrigin']!=PUBLICATION or p['canonicalOrigin']!=CANONICAL:raise ValueError('Invalid publication payload')
    for field in ['sourceCommit','controllerCommit']:
        if not isinstance(p[field],str) or not re.fullmatch(r'[a-f0-9]{40}',p[field]):raise ValueError('Invalid commit identity')
    u=urlsplit(p['deploymentURL'])
    if u.scheme!='https' or not re.fullmatch(r'[a-f0-9]{8,32}\.stefanzhang-com\.pages\.dev',u.hostname or '') or u.port or u.username or u.password or u.path!='' or u.query or u.fragment:raise ValueError('Expected immutable Pages URL')
    m=p['manifest']
    if not exact_keys(m,['path','bytes','sha256']) or m['path']!='/'+MANIFEST_PATH or not integer(m['bytes']) or m['bytes']>MAX_MANIFEST or not isinstance(m['sha256'],str) or not HEX64.fullmatch(m['sha256']):raise ValueError('Invalid manifest receipt')
    return p

def trusted_bot(record):
    creator=record.get('creator') or {};app=record.get('performed_via_github_app')
    # GitHub REST deployments created with GITHUB_TOKEN have bot creator but
    # app=null in observed API responses. A supplied different app is rejected.
    return creator.get('login')=='github-actions[bot]' and creator.get('id')==41898282 and creator.get('type')=='Bot' and (app is None or app.get('slug')=='github-actions')

def latest_receipt(fetcher):
    deployments=json_data(fetcher.get(API+'/deployments?environment=cn-pilot&per_page=1',1024*1024))
    if not isinstance(deployments,list) or len(deployments)>1:raise ValueError('Invalid deployment listing')
    if not deployments:return None
    d=deployments[0]
    if not integer(d.get('id')) or d.get('environment')!='cn-pilot' or not trusted_bot(d):raise ValueError('Untrusted deployment creator/environment')
    payload=d.get('payload');payload=json_data(payload) if isinstance(payload,str) else payload
    validate_payload(payload)
    if d.get('sha')!=payload['controllerCommit'] or d.get('ref')!=payload['controllerCommit']:raise ValueError('Deployment/controller commit mismatch')
    return {'deploymentId':d['id'],'payload':payload}

def confirmed(fetcher,receipt):
    payload=receipt['payload']
    statuses=json_data(fetcher.get(API+'/deployments/'+str(receipt['deploymentId'])+'/statuses?per_page=1',1024*1024))
    if not isinstance(statuses,list) or not statuses or statuses[0].get('state')!='success':return False
    if not trusted_bot(statuses[0]):raise ValueError('Untrusted success status creator')
    run=json_data(fetcher.get(API+'/actions/runs/'+payload['controllerRun'],1024*1024))
    if run.get('status')!='completed':return False
    if run.get('conclusion')!='success' or str(run.get('id'))!=payload['controllerRun'] or run.get('run_attempt')!=payload['controllerAttempt'] or run.get('head_branch')!='main' or run.get('head_sha')!=payload['controllerCommit'] or run.get('path','').split('@')[0] not in WORKFLOWS or run.get('head_repository',{}).get('full_name')!=REPO or run.get('event') not in ['workflow_dispatch','schedule']:raise ValueError('Controller run failed identity/success policy')
    return True

def sync_directory(directory):
    fd=os.open(directory,os.O_RDONLY)
    try:os.fsync(fd)
    finally:os.close(fd)

def sync_tree(directory):
    for root,dirs,files in os.walk(directory,topdown=False):
        for name in files:
            with open(Path(root)/name,'rb') as f:os.fsync(f.fileno())
        sync_directory(root)


def atomic_json(file,value):
    fd,name=tempfile.mkstemp(prefix=file.name+'.pending-',dir=file.parent);temp=Path(name)
    with os.fdopen(fd,'w',encoding='utf8') as f:json.dump(value,f,ensure_ascii=False,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())
    os.replace(temp,file);sync_directory(file.parent)

def regular_file(root,relative):
    current=root
    if current.is_symlink():raise ValueError('Symlink release root')
    for part in relative.split('/'):
        current=current/part
        if current.is_symlink():raise ValueError('Symlink in release')
    info=current.lstat()
    if not stat.S_ISREG(info.st_mode):raise ValueError('Nonregular release file')
    return current

def matches(root,relative,meta):
    try:
        file=regular_file(root,relative)
        if file.stat().st_size!=meta['bytes']:return False
        h=hashlib.sha256()
        with open(file,'rb') as f:
            for part in iter(lambda:f.read(65536),b''):h.update(part)
        return h.hexdigest()==meta['sha256']
    except (OSError,ValueError):return False

def active_target(base):
    link=base/'active'
    if not link.is_symlink():raise ValueError('Initial active recovery wrapper must be installed by maintainer')
    target=link.resolve(strict=True);releases=(base/'releases').resolve(strict=True)
    if target.parent!=releases or not target.is_dir():raise ValueError('Active target outside releases')
    return target

def swap_active(base,target):
    temp=base/('.active-next-'+uuid.uuid4().hex)
    try:
        os.symlink(str(target),temp);os.replace(temp,base/'active')
        sync_directory(base)
    finally:
        if temp.is_symlink():temp.unlink()


def finish_journal(base):
    (base/'.activation.json').unlink();sync_directory(base)

def recover_interrupted(base,command):
    file=base/'.activation.json'
    if not file.exists() and not file.is_symlink():return False
    data=json_data(regular_file(base,'.activation.json').read_bytes())
    if not exact_keys(data,['schema','previousDirectory','nextDirectory','artifactHash']) or data['schema']!=1 or not HEX64.fullmatch(data['artifactHash']):raise ValueError('Invalid activation recovery journal')
    for key in ['previousDirectory','nextDirectory']:
        if not isinstance(data[key],str) or not re.fullmatch(r'[A-Za-z0-9_-]+',data[key]):raise ValueError('Invalid recovery directory')
    if data['nextDirectory']!='cn-'+data['artifactHash']:raise ValueError('Invalid recovery identity')
    previous=base/'releases'/data['previousDirectory']
    if previous.is_symlink() or not previous.is_dir() or (base/'releases').is_symlink():raise ValueError('Recovery version unavailable')
    current=active_target(base)
    if current.name not in [data['previousDirectory'],data['nextDirectory']]:raise ValueError('Active was changed by maintainer during incomplete activation; inspect journal')
    if current!=previous:swap_active(base,previous)
    command('test');command('reload');finish_journal(base)
    return True


def run_command(which):
    command=TEST_COMMAND if which=='test' else RELOAD_COMMAND
    result=subprocess.run(command,capture_output=True,text=True,timeout=30)
    if result.returncode:raise RuntimeError('nginx '+which+' failed: '+result.stderr[-1500:])

class LocalTLS(http.client.HTTPSConnection):
    def connect(self):
        sock=socket.create_connection(('127.0.0.1',443),timeout=15)
        self.sock=ssl.create_default_context().wrap_socket(sock,server_hostname='stefanzhang.cn')

def local_get(route,limit):
    conn=LocalTLS('stefanzhang.cn',timeout=15)
    try:
        conn.request('GET',route,headers={'Host':'stefanzhang.cn','Accept-Encoding':'identity','Connection':'close'})
        response=conn.getresponse();body=response.read(limit+1)
        if response.status!=200 or len(body)>limit:raise ValueError('Local HTTPS status/size failure '+route)
        if response.getheader('x-robots-tag','').lower().find('noindex')!=-1:raise ValueError('Unexpected CN noindex')
        return body
    finally:conn.close()

def postcheck(payload,manifest):
    got=local_get('/'+MANIFEST_PATH,payload['manifest']['bytes'])
    if len(got)!=payload['manifest']['bytes'] or sha(got)!=payload['manifest']['sha256']:raise ValueError('Active HTTPS manifest mismatch')
    names=['index.html','rss.xml','search/index.html']
    image=next((n for n in manifest['files'] if n.startswith('images/opt/') and manifest['files'][n]['bytes']<1024*1024),None)
    if image:names.append(image)
    for name in names:
        if name not in manifest['files']:continue
        meta=manifest['files'][name];data=local_get(file_route(name),meta['bytes'])
        if len(data)!=meta['bytes'] or sha(data)!=meta['sha256']:raise ValueError('Active HTTPS file mismatch '+name)
    if not local_get('/healthz',1024).startswith(b'ok '):raise ValueError('Health endpoint body contract mismatch')

def failure_state(base):
    file=base/'.last-failure.json'
    if not file.exists() and not file.is_symlink():return None
    data=json_data(regular_file(base,'.last-failure.json').read_bytes())
    if not exact_keys(data,['schema','deploymentId','controllerRun','failures','retryAfter','error']) or data['schema']!=1 or not integer(data['deploymentId']) or not number(data['controllerRun']) or type(data['failures']) is not int or not 1<=data['failures']<=3 or not isinstance(data['retryAfter'],(int,float)) or not isinstance(data['error'],str):raise ValueError('Invalid local failure state')
    return data

def record_failure(base,receipt,previous,error):
    count=min(3,previous['failures']+1) if previous and previous['deploymentId']==receipt['deploymentId'] else 1
    atomic_json(base/'.last-failure.json',{'schema':1,'deploymentId':receipt['deploymentId'],'controllerRun':receipt['payload']['controllerRun'],'failures':count,'retryAfter':time.time()+[1800,7200,21600][count-1],'error':str(error)[:300]})

def clear_failure(base):
    file=base/'.last-failure.json'
    if file.exists() or file.is_symlink():file.unlink();sync_directory(base)

def discard_current_stage(stage,releases):
    # Only the mkdtemp path from this invocation is eligible. No glob cleanup.
    if stage.parent!=releases or not stage.name.startswith('.building-') or stage.is_symlink():raise ValueError('Refuse unsafe failed-stage cleanup')
    shutil.rmtree(stage);sync_directory(releases)

def stage_usage(files,manifest_bytes,conf,receipt,block):
    # Cached assets are copied, not linked. Budget their full allocation too.
    directories={'.','site','site/_delivery','nginx'}
    sizes=[manifest_bytes,*(len(s.encode('utf8')) for s in conf),
           len(json.dumps(receipt,ensure_ascii=False,indent=2).encode('utf8'))+1]
    for name,meta in files.items():
        sizes.append(meta['bytes'])
        parent=('site/'+name).rpartition('/')[0]
        while parent not in directories:
            directories.add(parent)
            parent=parent.rpartition('/')[0]
    blocks=len(directories)+sum((size+block-1)//block for size in sizes)
    return blocks*block,len(directories)+len(sizes)

def check_disk_budget(releases,stage=None):
    fs=statvfs(releases)
    block=fs.f_frsize or fs.f_bsize
    # df -P rounds used/(used+available) up; static-node-health fails at 85%.
    used=fs.f_blocks-fs.f_bfree
    usable=used+fs.f_bavail
    if block<=0 or usable<=0 or used<0 or fs.f_bavail<0:
        raise ValueError('Invalid receiver filesystem capacity')
    needed,inodes=stage_usage(*stage,block) if stage else (0,0)
    # Keep room for directory growth, journal, activation and rollback.
    headroom=(usable*84//100-used)*block-128*1024*1024
    if needed>headroom:
        raise ValueError(f'Disk budget exceeded: need {needed} bytes, budget {headroom} bytes (84% ceiling, 128 MiB reserve); no automatic pruning')
    if fs.f_files and fs.f_favail<inodes+128:
        raise ValueError(f'Inode budget exceeded: need {inodes}+128, available {fs.f_favail}; no automatic pruning')
    projected=((used+needed//block)*100+usable-1)//usable
    if stage and (projected>=80 or 2*needed>headroom or (fs.f_files and 2*inodes+128>fs.f_favail)):
        print(f'WARNING: HK release storage low: projected {projected}%, remaining budget {headroom-needed} bytes, available inodes {fs.f_favail-inodes}; review retained versions',file=sys.stderr)


def duplicate_digest(installed,receipt):
    return sha(json.dumps([installed,receipt],sort_keys=True,separators=(',',':')).encode())

def already_installed(base,receipt):
    """Only an idle shortcut. Never stage or change a file based on this check."""
    target=active_target(base)
    try:
        installed=json_data(regular_file(target,'receipt.json').read_bytes())
        success=json_data(regular_file(base,'last-success.json').read_bytes())
    except FileNotFoundError:
        return False  # legacy wrapper or interrupted activation
    p=receipt['payload']
    if not isinstance(success,dict) or not integer(success.get('deploymentId')):raise ValueError('Invalid last success identity')
    if success['deploymentId']>receipt['deploymentId']:raise ValueError('Refusing older deployment than last success')
    if not isinstance(installed,dict) or target.name!='cn-'+p['artifactHash']:return False
    if installed!=receipt:
        # A verified duplicate handoff must not rewrite the original activation
        # time or the release's immutable receipt. Bind its no-op to both IDs.
        if success.get('duplicate')!=duplicate_digest(installed,receipt):return False
    return (success['deploymentId']==installed.get('deploymentId') and success.get('directory')==str(target)
            and success.get('artifactHash')==p['artifactHash'] and success.get('controllerRun')==installed.get('payload',{}).get('controllerRun')
            and type(success.get('activatedAt')) in (float,int) and matches(target,'site/'+MANIFEST_PATH,p['manifest']))

# The 100s timer is unchanged. Account for whole discovery batches (1 idle,
# 2-3 pending, up to 4 with retention). Allow three requests of burst before
# deferring a batch; never interrupt identity checks to meet this local budget.
RECONCILE=300
FAST_WINDOW=720
REQUEST_SECONDS=90
BURST=3*REQUEST_SECONDS

def poll_state(path,now):
    try:
        row=json_data(retention.regular(path,1024))
        if (exact_keys(row,('checked','hint','fastUntil','debtUntil','failed'))
                and all(type(row[k]) is int for k in ('checked','fastUntil','debtUntil'))
                and type(row['failed']) is bool and 0<row['checked']<=now
                and 0<=row['fastUntil']<=row['checked']+FAST_WINDOW
                and 0<=row['debtUntil']<=row['checked']+BURST+4*REQUEST_SECONDS
                and (row['hint'] is None or (isinstance(row['hint'],str) and HEX64.fullmatch(row['hint'])))):
            return row
    except (FileNotFoundError,ValueError,RecursionError):
        pass
    # Timing only. A cache miss (including clock rollback) forces a fresh read.
    return dict(checked=0,hint=None,fastUntil=0,debtUntil=0,failed=False)

def scheduled_handoff(base,fetcher,previous):
    path=base/'.github-poll.json'
    now=int(time.time())
    state=poll_state(path,now)
    debt=state['debtUntil']
    if debt>now+BURST:
        print(json.dumps(dict(event='github-poll',reason='budget',requests=0,retryAt=debt-BURST)),flush=True)
        if previous or state['failed']:raise RuntimeError('Failed handoff pending GitHub request budget')
        return None,{'status':'deferred'}
    hint=fetcher.preview_hint()
    changed=hint is not None and state['hint'] is not None and hint!=state['hint']
    fast=now+FAST_WINDOW if changed else state['fastUntil']
    if not state['checked']:reason='initial'
    elif changed:reason='change'
    elif previous or state['failed']:reason='retry'
    elif now<fast:reason='fast'
    elif now-state['checked']>=RECONCILE:reason='periodic'
    else:
        print(json.dumps(dict(event='github-poll',reason='idle',requests=0,hint=bool(hint))),flush=True)
        return None,{'status':'deferred'}
    before=fetcher.github_calls
    failed=True
    try:
        receipt,idle=inspect_handoff(base,fetcher,previous)
        # A pending controller deserves a prompt recheck even without an alias change.
        if idle and idle['status']=='waiting' and fetcher.github_calls-before>1:
            fast=now+FAST_WINDOW
        failed=False
        return receipt,idle
    finally:
        count=fetcher.github_calls-before
        atomic_json(path,dict(checked=now,hint=hint or state['hint'],fastUntil=fast,
                              debtUntil=max(debt,now)+count*REQUEST_SECONDS,failed=failed))
        print(json.dumps(dict(event='github-poll',reason=reason,requests=count,
                              hint=bool(hint),remaining=fetcher.github_remaining)),flush=True)

def inspect_handoff(base,fetcher,previous):
    receipt=latest_receipt(fetcher)
    if receipt is None:return None,{'status':'waiting'}
    if previous and previous['deploymentId']==receipt['deploymentId'] and time.time()<previous['retryAfter']:
        raise RuntimeError('Deployment '+str(receipt['deploymentId'])+' remains failed; retry after '+str(int(previous['retryAfter']))+': '+previous['error'])
    if already_installed(base,receipt) and not previous:
        retention.on_idle(sys.modules[__name__],base,fetcher,receipt)
        return None,{'status':'unchanged','artifactHash':receipt['payload']['artifactHash']}
    if not confirmed(fetcher,receipt):return None,{'status':'waiting'}
    return receipt,None

def handoff(base,fetcher,previous,scheduled):
    wait=base/'.github-wait.json'
    if wait.exists() or wait.is_symlink():
        until=json_data(regular_file(base,wait.name).read_bytes())
        if not integer(until):raise ValueError('Invalid GitHub wait state')
        if until>time.time():raise RuntimeError('GitHub rate reserve; retry after '+str(until))
        wait.unlink()
    try:
        if scheduled:return scheduled_handoff(base,fetcher,previous)
        return inspect_handoff(base,fetcher,previous)
    finally:
        until=getattr(fetcher,'resume_at',0)
        if until>time.time():atomic_json(wait,until)

def pull_once(base=BASE,fetcher=None,command=run_command,verify=postcheck,*,scheduled=False):
    fetcher=fetcher or Fetcher();base=Path(base)
    if base.is_symlink() or not base.is_dir():raise ValueError('Maintainer must initialize fixed site directory')
    base=base.resolve(strict=True)
    # Only our site lock is taken; never touch the previous WP current pointer.
    lockfd=os.open(base/'.pull.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    with os.fdopen(lockfd,'r+') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:return {'status':'locked'}
        recover_interrupted(base,command)
        previous=failure_state(base)
        receipt,idle=handoff(base,fetcher,previous,scheduled)
        if idle is not None:return idle
        try:
            result=install_receipt(base,fetcher,receipt,command,verify)
            clear_failure(base)
            return result
        except Exception as error:
            record_failure(base,receipt,previous,error)
            raise

def install_receipt(base,fetcher,receipt,command,verify):
    """Called only while pull_once holds the site lock."""
    p=receipt['payload'];old=active_target(base)
    old_receipt=None
    try:old_receipt=json_data(regular_file(old,'receipt.json').read_bytes())
    except (OSError,ValueError):pass
    if old_receipt and old_receipt.get('payload',{}).get('artifactHash')==p['artifactHash'] and old_receipt.get('payload',{}).get('manifest')==p['manifest']:
        if old.name!='cn-'+p['artifactHash'] or not matches(old,'site/'+MANIFEST_PATH,p['manifest']):
            raise ValueError('Installed manifest or directory differs from active receipt')
        if old_receipt!=receipt and (base/'last-success.json').exists():
            success=json_data(regular_file(base,'last-success.json').read_bytes())
            if success.get('deploymentId')==old_receipt.get('deploymentId') and success.get('directory')==str(old):
                atomic_json(base/'last-success.json',{**success,'duplicate':duplicate_digest(old_receipt,receipt)})
        return {'status':'unchanged','artifactHash':p['artifactHash']}
    manifest_data=fetcher.get(p['deploymentURL'].rstrip('/')+'/'+MANIFEST_PATH,p['manifest']['bytes'])
    if len(manifest_data)!=p['manifest']['bytes'] or sha(manifest_data)!=p['manifest']['sha256']:raise ValueError('Manifest receipt SHA/bytes mismatch')
    manifest=json_data(manifest_data);validate_manifest(manifest)
    releases=base/'releases'
    if releases.is_symlink():raise ValueError('Symlink releases directory')
    final=releases/('cn-'+p['artifactHash'])
    conf=generate_nginx(manifest,final/'site')
    stage=None
    if final.exists():
        if final.is_symlink():raise ValueError('Symlink version directory')
        for name,meta in manifest['files'].items():
            if not matches(final/'site',name,meta):raise ValueError('Existing version differs; refuse overwrite')
        if regular_file(final/'site',MANIFEST_PATH).read_bytes()!=manifest_data or regular_file(final,'nginx/http.conf').read_text()!=conf[0] or regular_file(final,'nginx/server.conf').read_text()!=conf[1]:raise ValueError('Existing version metadata/config differs')
        check_disk_budget(releases)
    else:
        check_disk_budget(releases,(manifest['files'],len(manifest_data),conf,receipt))
        stage=Path(tempfile.mkdtemp(prefix='.building-',dir=releases))
        def obtain(item):
            name,meta=item;dest=stage/'site'/name;dest.parent.mkdir(parents=True,exist_ok=True)
            if matches(old/'site',name,meta):
                shutil.copyfile(regular_file(old/'site',name),dest)
                if not matches(stage/'site',name,meta):raise ValueError('Cached file changed while copying')
                os.chmod(dest,0o644)
            else:fetcher.download(p['deploymentURL'].rstrip('/')+file_route(name),dest,meta)
        try:
            os.chmod(stage,0o755);(stage/'site').mkdir(mode=0o755)
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:list(pool.map(obtain,manifest['files'].items()))
            target=stage/'site'/MANIFEST_PATH;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(manifest_data);os.chmod(target,0o644)
            (stage/'nginx').mkdir();(stage/'nginx/http.conf').write_text(conf[0]);(stage/'nginx/server.conf').write_text(conf[1])
            atomic_json(stage/'receipt.json',receipt)
            for directory,dirs,files in os.walk(stage):
                os.chmod(directory,0o755)
                for file in files:os.chmod(Path(directory)/file,0o644)
            sync_tree(stage)
            check_disk_budget(releases)  # Recheck after allocation, before rename/activation.
            os.rename(stage,final);sync_directory(releases)
        except Exception:
            # Remove only this invocation's incomplete stage, never releases.
            if stage.exists():discard_current_stage(stage,releases)
            raise
    switched=False
    atomic_json(base/'.activation.json',{'schema':1,'previousDirectory':old.name,'nextDirectory':final.name,'artifactHash':p['artifactHash']})
    try:
        switched=True;swap_active(base,final);command('test');command('reload')
        last=None
        for attempt in range(3):
            try:verify(p,manifest);last=None;break
            except Exception as error:last=error;time.sleep(1)
        if last:raise last
        atomic_json(base/'last-success.json',{'deploymentId':receipt['deploymentId'],'artifactHash':p['artifactHash'],'controllerRun':p['controllerRun'],'activatedAt':time.time(),'directory':str(final),'previousHash':old.name.removeprefix('cn-')})
        finish_journal(base)
    except Exception as error:
        if switched:
            swap_active(base,old)
            try:command('test');command('reload');finish_journal(base)
            except Exception as rollback_error:raise RuntimeError('Deployment failed and rollback reload failed; active restored to '+str(old)+': '+str(rollback_error)) from error
        elif (base/'.activation.json').exists():finish_journal(base)
        raise RuntimeError('Deployment failed; previous active restored: '+str(error)) from error
    return {'status':'deployed','artifactHash':p['artifactHash'],'files':len(manifest['files'])+1,'directory':str(final)}

def main():
    if sys.argv[1:]==['--retention-plan'] or (len(sys.argv)==3 and sys.argv[1]=='--retention-apply' and HEX64.fullmatch(sys.argv[2])):
        if os.geteuid()==0:raise ValueError('Use the unprivileged receiver account')
        raw=sys.stdin.buffer.read(262145)
        if len(raw)>262144:raise ValueError('Plan too large')
        print(json.dumps(retention.initialize(sys.modules[__name__],BASE,raw,sys.argv[2] if len(sys.argv)==3 else None)))
        return
    if len(sys.argv)!=1:raise ValueError('No online origin/root overrides are supported')
    result=pull_once(scheduled=True)
    if result['status']=='deployed':print(json.dumps(result))
if __name__=='__main__':
    try:main()
    except Exception as error:print(str(error),file=sys.stderr);sys.exit(1)
