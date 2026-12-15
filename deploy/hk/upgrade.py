#!/usr/bin/env python3
"""Upgrade a fixed receiver and optionally migrate its exact legacy timer. Never switch the website."""
import argparse,datetime,fcntl,json,os,re,stat
from pathlib import Path
import bootstrap as b

SERVICE='/etc/systemd/system/'+b.UNIT+'.service'
TIMER='/etc/systemd/system/'+b.UNIT+'.timer'
LEGACY_RECEIVER='2f7537a29cdbcf6500d7f22881f7eb0f27a38252'
LEGACY_TIMER='457d18d87f7a01f00f320bff639d3be02f91b73e99173f5ad97c13ce5a171225'

def check_units(status):
    for unit in [SERVICE,TIMER]:
        name=Path(unit).name
        if status(['show','--property=FragmentPath',name])!='FragmentPath='+unit or status(['show','--all','--property=DropInPaths',name])!='DropInPaths=':
            raise ValueError('Unexpected unit path or drop-in for '+name)

def render(package,commit):
    return (Path(package)/'templates'/(b.UNIT+'.service')).read_text().replace('@PROGRAM@','/usr/local/lib/stefan-blog-cn/'+commit).encode()
def trusted_file(p):
    if p.is_symlink() or not p.is_file():raise ValueError('Expected ordinary receiver file')
    if os.geteuid()==0 and (p.stat().st_uid!=0 or stat.S_IMODE(p.stat().st_mode)&0o022):raise ValueError('Receiver file is writable by non-root')
    return p.read_bytes()
def upgrade(root,package,previous,commit,ci_run,command=b.run,status=b.state,api=b.api_json,apply=False,faster_poll=False):
    root=Path(root);package=Path(package)
    if not re.fullmatch('[a-f0-9]{40}',previous) or previous==commit:raise ValueError('Exact distinct previous version required')
    identity=b.verify_package(package,commit,ci_run,api)
    service=b.path(root,SERVICE);old=render(package,previous);new=render(package,commit)
    if trusted_file(service)!=old:raise ValueError('Service differs from expected previous template')
    timer=b.path(root,TIMER);old_timer=trusted_file(timer);new_timer=(package/'templates'/(b.UNIT+'.timer')).read_bytes()
    if faster_poll:
        if previous!=LEGACY_RECEIVER or b.digest(old_timer)!=LEGACY_TIMER or old_timer==new_timer:
            raise ValueError('Unsupported previous receiver or timer for migration')
        check_units(status)
    elif old_timer!=new_timer:raise ValueError('Timer differs; refusing an implicit schedule change')
    if status(['is-active',b.UNIT+'.service']) not in ['inactive','failed']:raise ValueError('Receiver is running; retry later')
    timer_active=status(['is-active',b.UNIT+'.timer'])
    timer_enabled=status(['is-enabled',b.UNIT+'.timer'])
    if timer_active not in ['active','inactive'] or timer_enabled not in ['enabled','disabled']:raise ValueError('Unknown timer state')
    if faster_poll and (timer_active!='active' or timer_enabled!='enabled'):raise ValueError('Migration requires an active enabled timer')
    program=b.path(root,'/usr/local/lib/stefan-blog-cn/'+commit)
    if program.exists() or program.is_symlink():raise ValueError('New version directory already exists; inspect previous attempt')
    for p in [program.parent,service.parent]:
        if p.is_symlink() or not p.is_dir() or os.geteuid()==0 and (p.stat().st_uid!=0 or stat.S_IMODE(p.stat().st_mode)&0o022):raise ValueError('Untrusted installation directory')
    active=b.path(root,b.BASE+'/active')
    if not active.is_symlink():raise ValueError('Missing installed website pointer')
    def ready():
        if faster_poll and any(os.path.lexists(active.parent/n) for n in ['.activation.json','.last-failure.json','.github-wait.json']):
            raise ValueError('Receiver recovery, failure or backoff requires attention before migration')
    ready()
    unchanged={name:b.snapshot(b.path(root,name)) for name in [b.VHOST,b.HEALTH,b.BASE+'/active',b.BASE+'/current']}
    if not apply:return {'status':'validated-only','previous':previous,**identity,'timer':timer_active,'timerChange':faster_poll}
    # The same pre-existing lock as the non-root puller: no chmod/chown or new lock inode.
    fd=os.open(b.path(root,b.BASE+'/.pull.lock'),os.O_RDWR|os.O_NOFOLLOW)
    with os.fdopen(fd,'r+') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if trusted_file(service)!=old or trusted_file(timer)!=old_timer:raise ValueError('Concurrent receiver change')
        ready()
        if faster_poll:check_units(status)
        if status(['is-active',b.UNIT+'.timer'])!=timer_active or status(['is-enabled',b.UNIT+'.timer'])!=timer_enabled:raise ValueError('Timer state changed')
        backup=b.path(root,b.BACKUPS)/('upgrade-'+commit[:12]+'-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'))
        backup.mkdir(parents=True,mode=0o700)
        b.atomic_write(backup/'previous.service',old,0o600)
        b.atomic_write(backup/'previous.timer',old_timer,0o600)
        journal={'schema':1,**identity,'previous':previous,'oldServiceSHA256':b.digest(old),'newServiceSHA256':b.digest(new),'timerActive':timer_active,'timerEnabled':timer_enabled,'phase':'prepared'}
        journal.update(oldTimerSHA256=b.digest(old_timer),newTimerSHA256=b.digest(new_timer))
        def save():b.atomic_write(backup/'upgrade.json',(json.dumps(journal,indent=2)+'\n').encode(),0o600)
        save();attempted=[];starting=False
        def swap(file,before,after):
            if trusted_file(file)!=before:raise ValueError('Concurrent unit change before swap')
            # Remember intent before rename, including a possible directory fsync failure.
            attempted.append((file,before,after))
            b.atomic_write(file,after,0o644)
        def restart():
            if timer_active=='active':
                command(['/usr/bin/systemctl','start',b.UNIT+'.timer'])
                if status(['is-active',b.UNIT+'.timer'])!='active':raise RuntimeError('Timer did not resume')
        try:
            command(['/usr/bin/systemctl','stop',b.UNIT+'.timer'])
            if status(['is-active',b.UNIT+'.service']) not in ['inactive','failed']:raise ValueError('Receiver started concurrently; retry later')
            for name in b.PROGRAM_FILES:b.atomic_write(program/name,(package/name).read_bytes(),0o644)
            # Validate import/syntax before changing the live unit. No receiver execution.
            command(['/usr/bin/python3','-I','-c','import ast,pathlib,sys; [ast.parse(p.read_text()) for p in pathlib.Path(sys.argv[1]).glob("*.py")]',str(program)])
            if trusted_file(timer)!=old_timer:raise ValueError('Concurrent timer change before swap')
            swap(service,old,new)
            if faster_poll:
                swap(timer,old_timer,new_timer)
                command(['/usr/bin/systemd-analyze','verify',str(service),str(timer)])
            command(['/usr/bin/systemctl','daemon-reload'])
            if faster_poll:check_units(status)
            if trusted_file(service)!=new or trusted_file(timer)!=new_timer:raise ValueError('Receiver changed during reload')
            for name,snap in unchanged.items():
                if b.snapshot(b.path(root,name))!=snap:raise ValueError('Unrelated node state changed: '+name)
            if status(['is-enabled',b.UNIT+'.timer'])!=timer_enabled:raise ValueError('Timer enabled state changed')
            starting=True;restart()
            journal['phase']='installed';save()
        except Exception:
            if starting:command(['/usr/bin/systemctl','stop',b.UNIT+'.timer'])
            if any(trusted_file(file) not in [before,after] for file,before,after in attempted):
                raise RuntimeError('Concurrent unit change; automatic rollback refused')
            for file,before,after in reversed(attempted):
                if trusted_file(file)==after:b.atomic_write(file,before,0o644)
            if attempted:command(['/usr/bin/systemctl','daemon-reload'])
            if trusted_file(timer)!=old_timer or trusted_file(service)!=old:raise RuntimeError('Unexpected receiver state; restart refused')
            restart()
            journal['phase']='rolled-back';save();raise
        return {'status':'upgraded','previous':previous,**identity,'backup':str(backup),'website':'unchanged','timer':timer_active,'timerChange':faster_poll}

def main():
    p=argparse.ArgumentParser();p.add_argument('--package',required=True);p.add_argument('--previous',required=True);p.add_argument('--commit',required=True);p.add_argument('--ci-run',required=True);p.add_argument('--apply',action='store_true');p.add_argument('--faster-poll',action='store_true');a=p.parse_args()
    if os.geteuid()!=0:raise SystemExit('Receiver installation requires root; publication remains unprivileged')
    print(json.dumps(upgrade('/',a.package,a.previous,a.commit,a.ci_run,apply=a.apply,faster_poll=a.faster_poll)))
if __name__=='__main__':main()
