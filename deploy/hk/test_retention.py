import copy
import fcntl
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import puller as p
import retention as r
from test_puller import MemoryFetcher


class History(MemoryFetcher):
    def __init__(self):
        super().__init__()
        self.listing = []
        self.artifacts = []

    def get(self, url, limit):
        if 'verify-cn.yml/runs?' in url:
            self.api_calls.append(url)
            return json.dumps({'workflow_runs': self.listing}).encode()
        if '/artifacts?' in url:
            self.api_calls.append(url)
            return json.dumps({'total_count':len(self.artifacts),'artifacts': self.artifacts}).encode()
        return super().get(url, limit)


class RetentionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.releases = self.base/'releases'
        self.old = self.releases/'legacy-wrapper'
        self.old.mkdir(parents=True)
        os.symlink(self.old,self.base/'active')
        self.f = History()
        self.rows = []
        with patch('puller.check_disk_budget'):
            for n in range(3):
                self.install(n)
        self.plan = dict(schema=1,pins=[],stable=[v['hash'] for v in self.rows[:2]],
                         restored=[dict(row=v,zipSHA='9'*64,attempt=1) for v in self.rows])

    def once(self):
        return p.pull_once(self.base,self.f,lambda cmd:None,lambda a,b:None)

    def install(self,n):
        self.f.payload.update(artifactHash=str(n)*64,sourceRun=str(123+n),controllerRun=str(456+n))
        self.f.run['id']=456+n
        self.f.deployment['id']=100+n
        self.f.bytes['index.html']=str(n).encode()
        self.f.manifest['files']['index.html']={'bytes':1,'sha256':p.sha(str(n).encode())}
        self.f.refresh()
        self.assertEqual(self.once()['status'],'deployed')
        self.rows.insert(0,r.identity(p,self.base,str(n)*64))

    def adopt(self,apply=True):
        raw=json.dumps(self.plan).encode()
        return r.initialize(p,self.base,raw,p.sha(raw) if apply else None)

    def test_adopt_only_prechecked_managed_copies_and_never_twice(self):
        raw=json.dumps(self.plan).encode()
        with self.assertRaisesRegex(ValueError,'digest'):r.initialize(p,self.base,raw,'0'*64)
        with (self.base/'.pull.lock').open() as held:
            fcntl.flock(held,fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError): self.adopt()
        self.assertFalse(self.adopt(False)['applied'])
        self.assertFalse((self.base/r.STATE).exists())
        self.assertEqual(len(list(self.releases.iterdir())),4)
        self.assertEqual(self.adopt()['retired'],['0'*64])
        with self.assertRaisesRegex(ValueError,'initialized'):self.adopt()
        self.assertTrue(self.old.is_dir())
        self.assertEqual(len(list(self.releases.iterdir())),3)
        self.assertEqual(p.active_target(self.base),r.root_for(self.base,'2'*64))
        self.assertTrue(r.root_for(self.base,'1'*64).is_dir())

    def test_hold_and_conflicting_pointers_or_inventory_prevent_any_deletion(self):
        root=r.root_for(self.base,'0'*64)
        for hold in ['.activation.json','.last-failure.json','.retention-hold','releases/.building-x',
                     'releases/.retiring-x','releases/cn-unknown']:
            path=self.base/hold
            path.touch()
            with self.assertRaises(ValueError):self.adopt()
            path.unlink()
        os.symlink(root,self.base/'current')
        with self.assertRaisesRegex(ValueError,'aliased'):self.adopt()
        (self.base/'current').unlink()
        self.plan['restored'][1]['row']['manifest']='7'*64
        with self.assertRaises(ValueError):self.adopt()
        self.assertTrue(root.exists())
        self.assertFalse((self.base/r.STATE).exists())

    def test_link_extra_file_and_edited_bytes_including_previous_are_protected(self):
        for n in ['0','1','2']:
            root=r.root_for(self.base,n*64)
            extra=root/'more'
            for make in [lambda:extra.touch(),lambda:extra.symlink_to(self.old),
                         lambda:os.link(root/'site/index.html',extra)]:
                make()
                with self.assertRaises(ValueError):self.adopt()
                extra.unlink()
            file=root/'site/index.html'
            old=file.read_bytes()
            file.write_bytes(b'!')
            with self.assertRaisesRegex(ValueError,'differs'):self.adopt()
            file.write_bytes(old)
        self.assertTrue(self.old.exists())
        self.assertTrue(r.root_for(self.base,'0'*64).exists())

    def test_pins_and_failed_retirement_quarantine(self):
        self.plan['pins']=['0'*64]
        self.assertEqual(self.adopt(False)['retired'],[])
        self.plan['pins']=[]
        with patch('retention.shutil.rmtree',side_effect=OSError,avoids_symlink_attacks=True):
            with self.assertRaises(OSError):self.adopt()
        self.assertEqual(len(list(self.releases.glob('.retiring-*'))),1)
        self.assertFalse((self.base/r.STATE).exists())
        self.assertTrue(r.root_for(self.base,'1'*64).is_dir())

    def next_version(self):
        self.adopt()
        with patch('puller.check_disk_budget'):self.install(3)
        row,first=self.rows[:2]
        verifier=dict(display_title='Verify CN installation - controller 459',id=777,run_attempt=2,
                      status='completed',conclusion='success',event='workflow_run',head_branch='main',
                      head_sha='c'*40,path='.github/workflows/verify-cn.yml',
                      head_repository={'full_name':p.REPO},repository={'full_name':p.REPO})
        identity=[103,'459',1,'c'*40,'b'*40,'126','3'*64,row['manifest'],first['manifest'],2]
        marker='hk-accepted-'+p.sha(json.dumps(identity,separators=(',',':')).encode())
        self.f.listing=[verifier]
        self.f.artifacts=[dict(name=marker,workflow_run={'id':777,'head_branch':'main','head_sha':'c'*40},
                               size_in_bytes=128,expired=False)]
        self.f.api_calls.clear()

    def test_installation_waits_for_full_success_and_resumes_ordinary_idle_cost(self):
        self.next_version()
        self.once()
        self.assertEqual(len(self.f.api_calls),1)
        self.f.listing[0]['status']='in_progress'
        with patch('retention.time.time',return_value=2000000000):
            self.once(); self.once()
        self.assertEqual(len(self.f.api_calls),4)
        self.assertTrue(r.root_for(self.base,'1'*64).exists())
        self.f.listing[0]['status']='completed'
        with patch('retention.time.time',return_value=2000000400):
            self.once()
        self.assertFalse(r.root_for(self.base,'1'*64).exists())
        self.assertTrue(r.root_for(self.base,'2'*64).exists())
        self.assertTrue(self.old.exists())
        self.assertEqual(json.loads((self.base/r.STATE).read_bytes())['stable'],self.rows[:2])
        self.f.api_calls.clear()
        self.once()
        self.assertEqual(len(self.f.api_calls),1)

    def test_reject_failed_foreign_partial_expired_and_wrong_verification_attempts(self):
        self.next_version()
        for update in [dict(conclusion='failure'),dict(head_branch='fork'),dict(run_attempt=1),dict(head_sha='a'*40),
                       dict(path='another.yml'),dict(display_title='Verify CN installation - controller 458')]:
            self.f.listing[0].update(update)
            try:self.assertFalse(r.accepted(p,self.f,*self.rows[:2]))
            except ValueError:pass
            self.f.listing[0].update(dict(conclusion='success',head_branch='main',head_sha='c'*40,run_attempt=2,
              path='.github/workflows/verify-cn.yml',display_title='Verify CN installation - controller 459'))
        items=copy.deepcopy(self.f.artifacts)
        for change in [[],items*2,[dict(items[0],expired=True)],[dict(items[0],name='unrelated')]]:
            self.f.artifacts=change
            self.assertFalse(r.accepted(p,self.f,*self.rows[:2]))
        self.assertTrue(r.root_for(self.base,'1'*64).exists())
