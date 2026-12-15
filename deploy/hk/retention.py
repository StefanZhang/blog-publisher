"""Two verified rollback slots. Never select victims by age, size or a directory glob."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import time
import uuid

from routing import MANIFEST_PATH, MAX_MANIFEST, HEX64, generate_nginx

STATE = '.retention.json'


def require(ok, reason):
    if not ok:
        raise ValueError('Retention held: '+reason)


def regular(path, limit):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and 0 < st.st_size <= limit, 'unsafe metadata')
    return path.read_bytes()


def root_for(base, digest):
    require(isinstance(digest, str) and HEX64.fullmatch(digest), 'bad release identity')
    return base/'releases'/('cn-'+digest)


def identity(p, base, digest):
    root = root_for(base, digest)
    require(root.resolve(strict=True) == root and root.is_dir(), 'unexpected directory')
    receipt = p.json_data(regular(root/'receipt.json', 65536))
    require(p.exact_keys(receipt, ['deploymentId', 'payload']) and p.integer(receipt['deploymentId']), 'invalid receipt')
    data = p.validate_payload(receipt['payload'])
    require(data['artifactHash'] == digest, 'directory/receipt mismatch')
    return dict(hash=digest, deployment=receipt['deploymentId'], manifest=data['manifest']['sha256'],
                commit=data['sourceCommit'], run=data['sourceRun'], controller=data['controllerRun'],
                controllerAttempt=data['controllerAttempt'], controllerCommit=data['controllerCommit'])


def inspect(p, base, row):
    """Require the exact unpacked inventory and the receiver's generated configs."""
    root = root_for(base, row['hash'])
    require(identity(p, base, row['hash']) == row, 'release identity changed')
    raw = p.regular_file(root, 'site/'+MANIFEST_PATH)
    data = regular(raw, MAX_MANIFEST)
    require(p.sha(data) == row['manifest'], 'manifest mismatch')
    manifest = p.json_data(data)
    http, server = generate_nginx(manifest, root/'site')
    expected = {'receipt.json', 'nginx/http.conf', 'nginx/server.conf', 'site/'+MANIFEST_PATH}
    expected.update('site/'+name for name in manifest['files'])
    directories = {str(parent) for name in expected for parent in Path(name).parents}
    device = base.stat().st_dev
    todo = [root]
    while todo:
        item = todo.pop()
        name = item.relative_to(root).as_posix()
        st = item.lstat()
        require(st.st_dev == device, 'mounted path')
        if stat.S_ISDIR(st.st_mode):
            require(name in directories and not os.path.ismount(item), 'extra or mounted directory')
            todo.extend(item.iterdir())
        else:
            require(name in expected and stat.S_ISREG(st.st_mode) and st.st_nlink == 1, 'unexpected file or link')
            expected.remove(name)
    require(not expected, 'incomplete inventory')
    for name, text in [('http.conf',http),('server.conf',server)]:
        require((root/'nginx'/name).read_bytes() == text.encode(), 'configuration differs')
    for name, meta in manifest['files'].items():
        require(p.matches(root/'site',name,meta), 'file differs from archive')
    return root.lstat().st_ino


def guard(p, base, first):
    root = root_for(base, first['hash'])
    require(base.resolve(strict=True) == base and (base/'releases').resolve(strict=True) == base/'releases',
            'unexpected root')
    require(os.readlink(base/'active') == str(root) and p.active_target(base) == root, 'active pointer changed')
    require(identity(p, base, first['hash']) == first, 'active receipt changed')
    require(not any(os.path.lexists(base/k) for k in ['.activation.json','.last-failure.json','.retention-hold']),
            'recovery or hold pending')
    require(not any(f.name.startswith(('.building-','.retiring-')) for f in (base/'releases').iterdir()),
            'unfinished work')
    success = p.json_data(regular(base/'last-success.json',65536))
    require(success['deploymentId'] == first['deployment'] and success['directory'] == str(root)
            and success['artifactHash'] == first['hash'] and success['controllerRun'] == first['controller'],
            'unconfirmed installation')
    require(type(success['activatedAt']) in (int,float) and 0 < success['activatedAt'] <= time.time()+5,'invalid activation time')
    return success


def validate(p, base, rows, pins):
    require(type(rows) is list and 2 <= len(rows) <= 100 and type(pins) is list, 'invalid plan')
    require(all(isinstance(h,str) and HEX64.fullmatch(h) for h in pins), 'invalid pin')
    require(len(set(r['hash'] for r in rows)) == len(rows) and
            all(a['deployment'] > b['deployment'] for a,b in zip(rows,rows[1:])), 'not in installation order')
    guard(p,base,rows[0])
    protected = set(pins) | {r['hash'] for r in rows[:2]}
    # Protect any legacy pointer or alias to a managed release. Ignore unrelated directories.
    candidates = [r for r in rows[2:] if r['hash'] not in protected]
    victims = {root_for(base,r['hash']) for r in candidates}
    for link in [base/'current',*(base/'releases').iterdir()]:
        if link.is_symlink():
            target = link.resolve()
            require(not any(t == target or t in target.parents for t in victims), 'aliased release')
    return candidates


def rotate(p,base,rows,pins,apply=False):
    candidates = validate(p,base,rows,pins)
    pointer = (base/'active').lstat().st_ino
    ids = {r['hash']:inspect(p,base,r) for r in rows}
    old = [r['hash'] for r in candidates]
    if apply:
        require(shutil.rmtree.avoids_symlink_attacks,'safe directory removal unavailable')
        for r in candidates:
            require(validate(p,base,rows,pins) == candidates and (base/'active').lstat().st_ino==pointer,'plan changed')
            for stable in rows[:2]:
                require(identity(p,base,stable['hash'])==stable and root_for(base,stable['hash']).lstat().st_ino==ids[stable['hash']],
                        'stable pair changed')
            path = root_for(base,r['hash'])
            require(path.lstat().st_ino == ids[r['hash']] and identity(p,base,r['hash']) == r,'changed before rotation')
            retired = path.parent/('.retiring-'+uuid.uuid4().hex)
            path.rename(retired)
            require(retired.lstat().st_ino == ids[r['hash']] and not retired.is_symlink(),'directory changed')
            shutil.rmtree(retired)
            p.sync_directory(path.parent)
        p.atomic_json(base/STATE,dict(schema=1,stable=rows[:2],pins=pins))
    return dict(kept=[r['hash'] for r in rows[:2]],pinned=pins,retired=old,applied=apply)


def initialize(p,base,raw,expected=None):
    """One-time adoption of an independently restored historical inventory."""
    plan = p.json_data(raw)
    require(p.exact_keys(plan,['schema','stable','pins','restored']) and plan['schema']==1,'bad initial plan')
    digest = p.sha(raw)
    require(expected is None or digest==expected,'plan digest changed')
    restored = plan['restored']
    require(type(restored) is list and len(restored)>=2,'missing archive checks')
    rows = []
    for entry in restored:
        require(p.exact_keys(entry,['row','zipSHA','attempt']) and isinstance(entry['zipSHA'],str)
                and HEX64.fullmatch(entry['zipSHA']) and p.integer(entry['attempt']), 'missing restore identity')
        rows.append(entry['row'])
    require(plan['stable']==[r['hash'] for r in rows[:2]],'wrong initial rollback pair')
    require(len({r['run'] for r in rows})==len(rows), 'ambiguous source runs')
    with os.fdopen(os.open(base/'.pull.lock',os.O_RDWR|os.O_NOFOLLOW),'r+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX|fcntl.LOCK_NB)
        require(not os.path.lexists(base/STATE), 'already initialized')
        require({f.name for f in (base/'releases').iterdir() if f.name.startswith('cn-')} ==
                {'cn-'+r['hash'] for r in rows},'different installed inventory')
        return dict(plan=digest,**rotate(p,base,rows,plan['pins'],expected is not None))


def accepted(p,fetcher,row,previous):
    # Only the independent full verification workflow can create this marker.
    # Check both its attempt and its completion: uploading an artifact alone is insufficient.
    def get(endpoint):
        return p.json_data(fetcher.get(p.API+'/'+endpoint,2*1024*1024))
    listing=get('actions/workflows/verify-cn.yml/runs?branch=main&per_page=20')
    title='Verify CN installation - controller '+row['controller']
    matches=[r for r in listing['workflow_runs'] if r['display_title']==title]
    if not matches:return False
    run=max(matches,key=lambda r:r['id'])
    if run['status']!='completed' or run['conclusion']!='success':return False
    require(p.integer(run['id']) and p.integer(run['run_attempt']) and run['head_branch']=='main'
            and run['event'] in ['workflow_run','workflow_dispatch'] and run['head_sha']==row['controllerCommit']
            and run['path']=='.github/workflows/verify-cn.yml'
            and run['head_repository']['full_name']==p.REPO and run['repository']['full_name']==p.REPO,'untrusted verifier')
    key=[row['deployment'],row['controller'],row['controllerAttempt'],row['controllerCommit'],row['commit'],
         row['run'],row['hash'],row['manifest'],previous['manifest'],run['run_attempt']]
    marker='hk-accepted-'+p.sha(json.dumps(key,separators=(',',':')).encode())
    items=get('actions/runs/'+str(run['id'])+'/artifacts?per_page=100')
    require(items['total_count']==len(items['artifacts']),'truncated verification')
    relevant=[x for x in items['artifacts'] if x['name']==marker]
    if len(relevant)!=1:return False
    item=relevant[0]
    ref=item['workflow_run']
    return (item['expired'] is False and ref['id']==run['id'] and ref['head_branch']=='main'
            and ref['head_sha']==run['head_sha'] and 0<item['size_in_bytes']<=4096)


def on_idle(p,base,fetcher,receipt):
    """Already under the receiver lock. No API reads in steady state."""
    if not os.path.lexists(base/STATE):return
    state=p.json_data(regular(base/STATE,65536))
    require(p.exact_keys(state,['schema','stable','pins']) and state['schema']==1 and len(state['stable'])==2,
            'missing stable pair')
    first,second=state['stable']
    current=receipt['payload']['artifactHash']
    if first['hash']==current:return
    row=identity(p,base,current)
    if row['deployment']!=receipt['deploymentId']:return
    success=guard(p,base,row)
    if success.get('previousHash')!=first['hash']:
        print('Retention held: unresolved prior publication; keep all copies',flush=True)
        return
    now=int(time.time())
    if now < success['activatedAt']+180 or now < success.get('nextRotationCheck',0):return
    p.atomic_json(base/'last-success.json',{**success,'nextRotationCheck':now+360})
    if accepted(p,fetcher,row,first):
        # The proof may have taken a while. Do not act across a concurrent handoff.
        require(p.latest_receipt(fetcher)==receipt, 'superseded handoff')
        require(p.json_data(regular(base/STATE,65536))==state, 'rotation state changed')
        result=rotate(p,base,[row,first,second],state['pins'],True)
        print(json.dumps({'retention':result}),flush=True)
