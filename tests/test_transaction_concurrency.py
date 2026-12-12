"""Real concurrent processes exercise lock phases, rebasing and independent revisions."""
import concurrent.futures,fcntl,json,os,signal,subprocess,time,unittest
from support.transactions import TransactionFixture,OLD,NEW

class TransactionConcurrencyTests(unittest.TestCase):
 def test_slow_fetch_does_not_block_reads_or_core_access_and_profile_saves(self):
  with TransactionFixture() as f:
   pending=f.start_subscription(BLOCK_FETCH='1')
   try:
    f.wait_file('fetch-started');started=time.monotonic()
    read=subprocess.run(['ucode',str(f.scripts/'profile_command.uc'),'get'],capture_output=True,text=True,env=f.env,timeout=2)
    self.assertEqual(read.returncode,0,read.stderr);self.assertEqual(json.loads(read.stdout)['active'],'profile_custom')
    access=json.loads(read.stdout)['control'];access['proxy_self']='0'
    for key in ['listen_interfaces','lan_proxy_ipv4_ips','lan_proxy_ipv6_ips','lan_proxy_mac_addrs','lan_direct_ipv4_ips','lan_direct_ipv6_ips','lan_direct_mac_addrs','bypass_ipv4','bypass_ipv6']:access.setdefault(key,[])
    result=f.client(f.request('save_access',control=access));self.assertEqual(result.returncode,0,result.stdout+result.stderr)
    core=f.client(f.request('save_core',core={'log_level':'debug'}));self.assertEqual(core.returncode,0,core.stdout+core.stderr)
    cfg=f.config();p={k:v for k,v in cfg['profile_custom'].items() if not k.startswith('.')};p.update(id='profile_other',label='Other')
    result=f.client(f.request('save_profile',profile=p));self.assertEqual(result.returncode,0,result.stdout+result.stderr)
    self.assertLess(time.monotonic()-started,3)
    self.assertIsNone(pending.poll());(f.path/'release-fetch').touch();out,err=pending.communicate(timeout=10)
    self.assertEqual(pending.returncode,0,out+err);self.assertEqual(f.config()['config']['log_level'],'debug');self.assertEqual(f.config()['control']['proxy_self'],'0');self.assertIn('profile_other',f.config());self.assertIn(NEW,f.config())
   finally:
    if pending.poll() is None:os.killpg(pending.pid,signal.SIGKILL);pending.communicate()
 def test_node_updates_do_not_stale_core_or_access_revisions(self):
  with TransactionFixture() as f:
   request=f.request('save_core',core={'log_level':'debug'});before=f.revisions()
   result=f.subscription();self.assertEqual(result.returncode,0,result.stderr);after=f.revisions()
   self.assertNotEqual(before['nodes'],after['nodes']);self.assertEqual(before['core'],after['core']);self.assertEqual(before['control'],after['control'])
   result=f.client(request);self.assertEqual(result.returncode,0,result.stdout+result.stderr)
 def test_latest_active_profile_is_protected_when_it_changes_during_fetch(self):
  with TransactionFixture() as f:
   cfg=f.config();cfg['profile_other']={**cfg['profile_custom'],'main_node':OLD,'native':json.dumps({'route':{'final':'main-out'},'dns':{'servers':[{'type':'local','tag':'d'}],'final':'d'}})};f.write(cfg)
   pending=f.start_subscription(BLOCK_FETCH='1')
   try:
    f.wait_file('fetch-started');result=f.client(f.request('activate_profile',id='profile_other'));self.assertEqual(result.returncode,0,result.stdout+result.stderr)
    (f.path/'release-fetch').touch();out,err=pending.communicate(timeout=10)
    self.assertNotEqual(pending.returncode,0,out+err);self.assertIn(OLD,f.config());self.assertEqual(f.config()['config']['active_policy'],'profile_other')
   finally:
    if pending.poll() is None:os.killpg(pending.pid,signal.SIGKILL);pending.communicate()
 def test_fetch_settings_and_same_node_conflicts_preserve_newer_edits(self):
  for section,key,value in [('subscription','filter_nodes','whitelist'),(OLD,'address','192.0.2.99')]:
   with self.subTest(section=section),TransactionFixture() as f:
    pending=f.start_subscription(BLOCK_FETCH='1')
    try:
     f.wait_file('fetch-started');cfg=f.config();cfg[section][key]=value;f.write(cfg);(f.path/'release-fetch').touch();out,err=pending.communicate(timeout=10)
     self.assertNotEqual(pending.returncode,0,out+err);self.assertEqual(f.config()[section][key],value);self.assertIn(OLD,f.config())
    finally:
     if pending.poll() is None:os.killpg(pending.pid,signal.SIGKILL);pending.communicate()
 def test_unrelated_concurrent_saves_both_succeed(self):
  with TransactionFixture() as f:
   first=f.request('save_core',core={'log_level':'debug'});p={k:v for k,v in f.config()['profile_custom'].items() if not k.startswith('.')};second=f.request('save_profile',profile={**p,'id':'profile_custom','sniff':'0'})
   with concurrent.futures.ThreadPoolExecutor(2) as executor:
    results=list(executor.map(f.client,[first,second]))
   for result in results:self.assertEqual(result.returncode,0,result.stdout+result.stderr)
   self.assertEqual(f.config()['config']['log_level'],'debug');self.assertEqual(f.config()['profile_custom']['sniff'],'0')
 def test_commit_and_service_locks_timeout_after_five_seconds(self):
  for lock in ['commit.lock','service.lock']:
   with self.subTest(lock=lock),TransactionFixture() as f,(f.path/'run'/lock).open('w') as held:
    fcntl.flock(held,fcntl.LOCK_EX);before=f.config();started=time.monotonic();result=f.client(f.request('save_core',core={'log_level':'debug'}))
    self.assertNotEqual(result.returncode,0);self.assertGreaterEqual(time.monotonic()-started,4.9);self.assertLess(time.monotonic()-started,7);self.assertEqual(f.config(),before)
 def test_killed_fetch_releases_flock_without_removing_lock_file(self):
  with TransactionFixture() as f:
   pending=f.start_subscription(BLOCK_FETCH='1');f.wait_file('fetch-started');os.killpg(pending.pid,signal.SIGKILL);pending.communicate()
   self.assertTrue((f.path/'run/fetch.lock').exists());result=f.subscription();self.assertEqual(result.returncode,0,result.stdout+result.stderr)
 def test_stopped_or_inactive_saves_do_not_wait_for_missing_resource_bootstrap(self):
  with TransactionFixture() as f:
   (f.path/'data/resources/cn-ip/current').unlink();pending=f.start_subscription(BLOCK_FETCH='1')
   try:
    f.wait_file('fetch-started');cfg=f.config();p={k:v for k,v in cfg['profile_custom'].items() if not k.startswith('.')};p.update(id='profile_offline',label='Offline draft',main_node='gone')
    started=time.monotonic();result=f.client(f.request('save_profile',profile=p));self.assertEqual(result.returncode,0,result.stdout+result.stderr);self.assertLess(time.monotonic()-started,2)
    (f.path/'release-fetch').touch();out,err=pending.communicate(timeout=10);self.assertEqual(pending.returncode,0,out+err)
   finally:
    if pending.poll() is None:os.killpg(pending.pid,signal.SIGKILL);pending.communicate()

 def test_fetch_and_service_locks_reject_reversed_order(self):
  with TransactionFixture() as f:
   for function,marker in [('sfo_lock_fetch','SFO_SERVICE_LOCKED'),('sfo_lock_service','SFO_FETCH_LOCKED'),('sfo_lock_commit','SFO_FETCH_LOCKED')]:
    with self.subTest(function=function):
     result=subprocess.run(['sh','-c','. "$1"; '+function,'lock-check',str(f.scripts/'transaction_common.sh')],env={**f.env,marker:'1'},capture_output=True,text=True)
     self.assertNotEqual(result.returncode,0,result.stderr)
