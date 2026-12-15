import json,os,unittest
from unittest.mock import patch
import bootstrap as b
import upgrade as u
import test_bootstrap as tb
COMMIT=tb.COMMIT
class UpgradeTests(tb.BootstrapTests):
    # Reuse package/API fixture only, not inherited installer tests.
    def setUp(self):
        super().setUp();self.previous='d'*40
        b.atomic_write(b.path(self.root,u.SERVICE),u.render(self.package,self.previous),0o644)
        b.atomic_write(b.path(self.root,u.TIMER),(self.package/'templates'/(b.UNIT+'.timer')).read_bytes(),0o644)
        b.make_dirs(b.path(self.root,'/usr/local/lib/stefan-blog-cn'))
        os.symlink(b.CURRENT,b.path(self.root,b.BASE+'/active'))
        b.path(self.root,b.BASE+'/.pull.lock').touch()
    def status(self,args):
        if args[0]=='show':
            if '--property=DropInPaths' in args:return 'DropInPaths='
            return 'FragmentPath=/etc/systemd/system/'+args[-1]
        if args[-1]==b.UNIT+'.timer':return 'enabled' if args[0]=='is-enabled' else 'active'
        return 'inactive'
    def perform(self,apply=True):return u.upgrade(self.root,self.package,self.previous,COMMIT,'123',self.command,self.status,self.api,apply)
    def legacy_timer(self):
        self.previous=u.LEGACY_RECEIVER
        b.atomic_write(b.path(self.root,u.SERVICE),u.render(self.package,self.previous),0o644)
        old=(self.package/'fixtures'/'previous-pull.timer').read_bytes()
        self.assertEqual(b.digest(old),u.LEGACY_TIMER)
        b.atomic_write(b.path(self.root,u.TIMER),old,0o644)
        return old
    def migrate(self,apply=True):
        return u.upgrade(self.root,self.package,self.previous,COMMIT,'123',self.command,self.status,self.api,apply,faster_poll=True)
    def test_legacy_migration_is_explicit_verifies_units_and_preserves_site(self):
        old=self.legacy_timer()
        before={n:b.snapshot(b.path(self.root,n)) for n in [b.VHOST,b.HEALTH,b.BASE+'/active',b.BASE+'/current']}
        with self.assertRaisesRegex(ValueError,'implicit'):self.perform()
        self.assertEqual(self.migrate(False)['status'],'validated-only')
        self.assertEqual(self.calls,[])
        result=self.migrate()
        self.assertTrue(result['timerChange'])
        timer=b.path(self.root,u.TIMER);service=b.path(self.root,u.SERVICE)
        self.assertEqual(timer.read_bytes(),(self.package/'templates'/timer.name).read_bytes())
        for option in ['OnBootSec=2min','OnUnitInactiveSec=100s','RandomizedDelaySec=5s','AccuracySec=1s']:
            self.assertIn(option+'\n',timer.read_text())
        self.assertEqual(service.read_bytes(),u.render(self.package,COMMIT))
        self.assertIn(['/usr/bin/systemd-analyze','verify',str(service),str(timer)],self.calls)
        self.assertEqual(self.calls[-1],['/usr/bin/systemctl','start',b.UNIT+'.timer'])
        backup=b.Path(result['backup'])
        self.assertEqual((backup/'previous.timer').read_bytes(),old)
        self.assertEqual((backup/'previous.service').read_bytes(),u.render(self.package,self.previous))
        journal=json.loads((backup/'upgrade.json').read_bytes())
        self.assertEqual(journal['phase'],'installed');self.assertEqual(journal['oldTimerSHA256'],u.LEGACY_TIMER)
        self.assertEqual(journal['newTimerSHA256'],b.digest(timer.read_bytes()))
        self.assertEqual(before,{n:b.snapshot(b.path(self.root,n)) for n in before})
        self.assertFalse(any('nginx' in ' '.join(c) or 'enable' in c or 'restart' in c for c in self.calls))
    def test_migration_rejects_timer_drift_dropins_and_inactive_state(self):
        self.legacy_timer()
        original=self.status
        for option,answer in [('--property=DropInPaths','DropInPaths=other'),('--property=FragmentPath','FragmentPath=other'),
                              ('is-enabled','disabled'),('is-active','inactive')]:
            with patch.object(self,'status',side_effect=lambda args:answer if option in args else original(args)):
                with self.assertRaises(ValueError):self.migrate()
        for name in ['.activation.json','.last-failure.json','.github-wait.json']:
            f=b.path(self.root,b.BASE+'/'+name);f.touch()
            with self.assertRaisesRegex(ValueError,'before migration'):self.migrate()
            f.unlink()
        b.path(self.root,u.TIMER).write_text('customized')
        with self.assertRaisesRegex(ValueError,'previous'):self.migrate()
        self.assertFalse(self.calls)
    def fail_migration(self,fault):
        old=self.legacy_timer()
        def once(args):
            if fault in args:self.fail=None;return True
            return False
        self.fail=once
        with self.assertRaisesRegex(RuntimeError,'injected'):self.migrate()
        self.assertEqual(b.path(self.root,u.TIMER).read_bytes(),old)
        self.assertEqual(b.path(self.root,u.SERVICE).read_bytes(),u.render(self.package,self.previous))
        self.assertEqual(self.calls[-1],['/usr/bin/systemctl','start',b.UNIT+'.timer'])
        backup=next(b.path(self.root,b.BACKUPS).glob('upgrade-*/upgrade.json'))
        self.assertEqual(json.loads(backup.read_bytes())['phase'],'rolled-back')
    def test_verification_failure_restores_both_units(self):self.fail_migration('verify')
    def test_daemon_failure_restores_both_units(self):self.fail_migration('daemon-reload')
    def test_start_failure_restores_both_units_and_restarts_old_schedule(self):self.fail_migration('start')
    def test_partial_timer_write_failure_restores_both_units(self):
        old=self.legacy_timer()
        original=b.atomic_write
        def fail_after_replace(target,data,*args):
            original(target,data,*args)
            if target==b.path(self.root,u.TIMER) and data!=old:raise OSError('injected fsync')
        with patch.object(b,'atomic_write',side_effect=fail_after_replace),self.assertRaisesRegex(OSError,'fsync'):self.migrate()
        self.assertEqual(b.path(self.root,u.TIMER).read_bytes(),old)
        self.assertEqual(b.path(self.root,u.SERVICE).read_bytes(),u.render(self.package,self.previous))
        self.assertEqual(self.calls[-1],['/usr/bin/systemctl','start',b.UNIT+'.timer'])
    def test_upgrade_preserves_site_and_schedule(self):
        before={n:b.snapshot(b.path(self.root,n)) for n in [b.VHOST,b.HEALTH,b.BASE+'/active',b.BASE+'/current',u.TIMER]}
        self.assertEqual(self.perform(False)['status'],'validated-only');self.assertEqual(self.calls,[])
        result=self.perform();self.assertEqual(result['status'],'upgraded')
        self.assertEqual(b.path(self.root,u.SERVICE).read_bytes(),u.render(self.package,COMMIT))
        self.assertEqual(before,{n:b.snapshot(b.path(self.root,n)) for n in before})
        self.assertFalse(any('nginx' in ' '.join(c) or 'enable' in c or 'restart' in c for c in self.calls))
        self.assertEqual(self.calls[-1],['/usr/bin/systemctl','start',b.UNIT+'.timer'])
    def test_reload_failure_restores_old_unit(self):
        count=[0]
        def fail(args):
            if 'daemon-reload' in args:count[0]+=1;return count[0]==1
            return False
        self.fail=fail
        with self.assertRaises(RuntimeError):self.perform()
        self.assertEqual(b.path(self.root,u.SERVICE).read_bytes(),u.render(self.package,self.previous))
        self.assertEqual(self.calls[-1],['/usr/bin/systemctl','start',b.UNIT+'.timer'])
    def test_drift_running_service_and_existing_version_fail_before_mutation(self):
        with patch.object(self,'status',return_value='active'):
            with self.assertRaisesRegex(ValueError,'running'):self.perform()
        b.path(self.root,u.SERVICE).write_text('other service')
        with self.assertRaisesRegex(ValueError,'differs'):self.perform()
        self.assertEqual(self.calls,[])
    def test_busy_lock_does_not_stop_timer(self):
        import fcntl
        with b.path(self.root,b.BASE+'/.pull.lock').open('r+') as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):self.perform()
        self.assertEqual(self.calls,[])
# Do not re-run bootstrap cases against an already installed fixture.
for name in dir(tb.BootstrapTests):
    if name.startswith('test_') and name not in UpgradeTests.__dict__:setattr(UpgradeTests,name,None)
if __name__=='__main__':unittest.main()
