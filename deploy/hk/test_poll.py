import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

import puller as p
from test_puller import MemoryFetcher, volume


class Response(io.BytesIO):
    status = 200

    def __init__(self, data, headers):
        super().__init__(data)
        self.headers = headers


class PollTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        old = self.root/'releases'/'legacy-wrapper'
        old.mkdir(parents=True)
        (self.root/'active').symlink_to(old)
        self.state = self.root/'.github-poll.json'
        self.f = MemoryFetcher()
        self.actions = []
        self.headers = {}
        self.tag = '"'+'a'*32+'"'
        self.probes = 0
        self.log = io.StringIO()
        self.enterContext(contextlib.redirect_stdout(self.log))
        self.enterContext(patch('puller.statvfs',return_value=volume()))
        self.assertEqual(p.pull_once(self.root,self.f,self.actions.append,lambda *_:None)['status'],'deployed')
        self.f.api_calls.clear()
        self.actions.clear()

    def open(self, req, timeout):
        if req.get_method()=='HEAD':
            self.probes+=1
            self.assertEqual(req.full_url,'https://release-preview.stefanzhang-com.pages.dev/_delivery/manifest.json')
            self.assertEqual(timeout,4)
            self.assertIsNone(req.data)
            self.assertEqual({k.lower() for k in req.headers},{'user-agent','accept-encoding','cache-control'})
            if isinstance(self.tag,Exception):raise self.tag
            return Response(b'not a manifest',{'ETag':self.tag})
        return Response(self.f.get(req.full_url,2**20),self.headers)

    def tick(self, seconds):
        # A fresh receiver instance per invocation, just like the oneshot unit.
        client=p.Fetcher()
        client.opener.open=self.open
        client.download=self.f.download
        with patch('puller.time.time',return_value=2000000000+seconds):
            return p.pull_once(self.root,client,self.actions.append,lambda *_:None,scheduled=True)['status']

    def change(self):
        self.f.deployment['id']+=1
        self.f.payload['artifactHash']='e'*64

    def test_service_entry_and_idle_cost(self):
        with patch.object(p.sys,'argv',['puller.py']),patch.object(p,'pull_once',return_value={'status':'deferred'}) as run:
            p.main()
        run.assert_called_once_with(scheduled=True)
        before=(self.root/'last-success.json').read_bytes()
        states=[self.tick(t) for t in range(0,3600,100)]
        self.assertEqual(states,['unchanged','deferred','deferred']*12)
        self.assertEqual((self.probes,len(self.f.api_calls)),(36,12))
        self.assertEqual((self.root/'last-success.json').read_bytes(),before)
        self.assertFalse(self.actions)
        self.assertNotIn(self.tag[1:-1],self.log.getvalue()+self.state.read_text())
        self.assertEqual(sum(json.loads(s)['requests'] for s in self.log.getvalue().splitlines()),12)

    def test_change_wakes_early_but_cannot_authorize(self):
        self.tick(0)
        self.tag='"'+'b'*32+'"'
        self.change()
        self.f.run['status']='in_progress'
        self.assertEqual(self.tick(100),'waiting')
        self.assertEqual(len(self.f.api_calls),4)
        self.assertFalse(self.actions)
        self.f.run['status']='completed'
        self.assertEqual(self.tick(200),'deployed')
        self.assertEqual(len(self.f.api_calls),7)
        self.assertEqual(self.actions,['test','reload'])
        self.assertTrue(all('/deployments' in url or '/actions/runs/' in url for url in self.f.api_calls))
        for t in range(300,1600,100):self.tick(t)
        self.assertEqual(self.tick(1600),'deferred')
        self.assertLess(json.loads(self.state.read_bytes())['fastUntil'],2000001600)

    def test_unavailable_invalid_or_same_hint_never_blocks_reconciliation(self):
        self.tick(0)
        self.change()
        self.tag=urllib.error.HTTPError('https://ignored.invalid',302,'no redirect',{},None)
        self.assertEqual(self.tick(100),'deferred')
        self.tag='W/"'+'d'*32+'"'
        self.assertEqual(self.tick(200),'deferred')
        self.tag=TimeoutError()
        self.assertEqual(self.tick(300),'deployed')
        self.assertEqual(len(self.f.api_calls),4)
        self.tag='"'+'a'*32+'"'
        self.f.deployment['id']+=1
        self.assertEqual(self.tick(600),'unchanged')
        self.assertEqual(len(self.f.api_calls),7)
        self.assertIn('duplicate',json.loads((self.root/'last-success.json').read_bytes()))
        self.assertEqual(self.actions,['test','reload'])

    def test_flapping_alias_and_stuck_controller_have_bounded_cost(self):
        self.change()
        self.f.run['status']='in_progress'
        samples=[]
        for t in range(0,7200,100):
            self.tag='"'+format(t,'032x')+'"'
            before=len(self.f.api_calls)
            self.tick(t)
            samples.append(len(self.f.api_calls)-before)
        self.assertEqual(samples[:2],[3,3])
        self.assertEqual(set(samples),{0,3})
        self.assertLessEqual(max(sum(samples[i:i+36]) for i in range(37)),47)
        self.assertFalse(self.actions)
        self.f.run['status']='completed'
        self.assertIn('deployed',[self.tick(t) for t in range(7200,7700,100)])

    def test_remote_reserve_precedes_hint_and_survives_restart(self):
        self.change()
        self.headers={'X-RateLimit-Remaining':'6','X-RateLimit-Reset':'2000000900'}
        with self.assertRaisesRegex(RuntimeError,'rate reserve'):self.tick(0)
        with self.assertRaisesRegex(RuntimeError,'rate reserve'):self.tick(900)
        self.assertEqual((self.probes,len(self.f.api_calls)),(1,1))
        self.assertEqual(json.loads(self.log.getvalue())['remaining'],6)
        self.assertFalse(self.actions)
        self.headers={}
        self.assertEqual(self.tick(901),'deployed')

    def test_invalid_timing_state_cannot_suspend_or_authorize(self):
        self.tick(0)
        for bad in [b'not json',b'x'*1025,b'{"checked":1}',self.state.read_bytes()]:
            self.state.write_bytes(bad)
            self.assertEqual(self.tick(-100),'unchanged')
        self.assertEqual(len(self.f.api_calls),5)
        self.change()
        self.f.run['conclusion']='failure'
        for t in (200,300):
            with self.assertRaisesRegex(ValueError,'Controller run failed'):self.tick(t)
        self.assertFalse(self.actions)
        self.assertEqual(len(self.f.api_calls),11)

    def test_recovery_and_previous_failure_are_not_hidden_by_idle(self):
        self.tick(0)
        active=(self.root/'active').resolve()
        p.atomic_json(self.root/'.activation.json',dict(schema=1,previousDirectory='legacy-wrapper',
                      nextDirectory=active.name,artifactHash=self.f.payload['artifactHash']))
        self.assertEqual(self.tick(100),'deferred')
        self.assertEqual(self.actions,['test','reload'])
        self.assertEqual((self.root/'active').resolve().name,'legacy-wrapper')
        self.assertFalse((self.root/'.activation.json').exists())
        failure=self.root/'.last-failure.json'
        p.atomic_json(failure,dict(schema=1,deploymentId=100,controllerRun='456',failures=1,
                      retryAfter=2000001800,error='failed verification'))
        before=failure.read_bytes()
        with self.assertRaisesRegex(RuntimeError,'remains failed'):self.tick(200)
        self.assertEqual(failure.read_bytes(),before)

    def test_bad_hint_is_isolated_from_github_and_only_valid_tag_wakes(self):
        self.tick(0)
        self.tag='"'+'a'*32+'q"'
        self.assertEqual(self.tick(100),'deferred')
        self.tag='"'+'f'*32+'"'
        self.change()
        self.f.deployment['creator']={'login':'unverified'}
        with self.assertRaisesRegex(ValueError,'Untrusted deployment'):self.tick(200)
        self.assertEqual(len(self.f.api_calls),2)
        self.assertFalse(self.actions)

    def test_full_retention_batch_is_accounted_without_splitting(self):
        def rotation(module,base,fetcher,receipt):
            fetcher.get(p.API+'/actions/runs/456',10000)
            fetcher.get(p.API+'/actions/runs/456/artifacts',10000)
            self.assertEqual(p.latest_receipt(fetcher),receipt)
        with patch('puller.retention.on_idle',side_effect=rotation):
            self.tick(0)
            self.tag='"'+'d'*32+'"'
            self.tick(100)
            self.assertEqual(len(self.f.api_calls),8)
            self.assertEqual(self.tick(200),'deferred')
            self.assertEqual(self.tick(400),'deferred')
            self.assertEqual(len(self.f.api_calls),8)
            self.assertEqual(self.tick(500),'unchanged')
            self.assertEqual(len(self.f.api_calls),12)
