"""Client transactions execute real UCI logic and real flock against temporary files."""
import copy,json,unittest
from support.transactions import TransactionFixture

class ClientTransactionTests(unittest.TestCase):
 def test_independent_saves_preserve_every_unrelated_section(self):
  for operation in ['save_core','save_access','save_profile']:
   with self.subTest(operation=operation),TransactionFixture() as f:
    before=f.config()
    if operation=='save_core':payload={'core':{k:before['config'][k] for k in ['proxy_mode','ipv6_support','bind_interface','log_level','tcpip_stack','udp_mapping','udp_filtering','udp_timeout','udp_nat_max']}};payload['core']['log_level']='debug';affected='config'
    elif operation=='save_access':
     control={**before['control'],'proxy_self':'0'};control.pop('.type')
     for key in ['listen_interfaces','lan_proxy_ipv4_ips','lan_proxy_ipv6_ips','lan_proxy_mac_addrs','lan_direct_ipv4_ips','lan_direct_ipv6_ips','lan_direct_mac_addrs','bypass_ipv4','bypass_ipv6']:control[key]=[]
     payload={'control':control};affected='control'
    else:
     p={k:v for k,v in before['profile_custom'].items() if not k.startswith('.')};payload={'profile':{**p,'id':'profile_custom','sniff':'0'}};affected='profile_custom'
    result=f.client(f.request(operation,**payload));self.assertEqual(result.returncode,0,result.stdout+result.stderr)
    self.assertEqual({k:v for k,v in before.items() if k!=affected},{k:v for k,v in f.config().items() if k!=affected})
    self.assertEqual(f.actions(),['check_access','apply_access'] if operation=='save_access' else ['check_client','restart_core'])
 def test_stopped_client_stays_stopped_and_inactive_profile_does_not_restart(self):
  for state in ['0 0','0 1','1 1']:
   with self.subTest(state=state),TransactionFixture(state) as f:
    cfg=f.config();p=copy.deepcopy(cfg['profile_custom']);p.pop('.type');p.update(id='profile_other',label='Inactive',main_node='missing');result=f.client(f.request('save_profile',profile=p))
    self.assertEqual(result.returncode,0,result.stdout+result.stderr);self.assertEqual(f.actions(),[]);self.assertEqual((f.path/'runtime').read_text(),state)
 def test_stale_same_section_is_rejected_and_unrelated_pending_server_is_allowed(self):
  with TransactionFixture() as f:
   request=f.request('save_core',core={'log_level':'error'});cfg=f.config();cfg['config']['log_level']='debug';f.write(cfg)
   result=f.client(request);self.assertNotEqual(result.returncode,0);self.assertEqual(f.config()['config']['log_level'],'debug')
   request=f.request('save_core',core={'log_level':'error'});result=f.client(request,SFO_TEST_PENDING=json.dumps([['set','server','log_level','debug']]))
   self.assertEqual(result.returncode,0,result.stdout+result.stderr)
 def test_failed_validation_and_activation_restore_scope_and_actual_instances(self):
  for failure in ['validation','activation','exit','unrelated-edit','rollback-conflict']:
   with self.subTest(failure=failure),TransactionFixture() as f:
    before=f.config();result=f.client(f.request('save_core',core={'log_level':'debug'}),FAILURE=failure)
    self.assertNotEqual(result.returncode,0,result.stdout)
    self.assertEqual(f.config()['config']['log_level'],'fatal' if failure=='rollback-conflict' else before['config']['log_level'])
    if failure=='unrelated-edit':self.assertEqual(f.config()['server']['log_level'],'fatal')
    if failure!='rollback-conflict':self.assertEqual((f.path/'runtime').read_text(),'1 1')
    self.assertNotIn('restart',f.actions());self.assertNotIn('stop',f.actions())
 def test_core_and_firewall_and_explicit_power_are_distinct(self):
  with TransactionFixture() as f:
   result=f.client(f.request('save_core',core={'proxy_mode':'tun'}));self.assertEqual(result.returncode,0,result.stdout+result.stderr);self.assertEqual(f.actions(),['check_client','check_access','restart'])
  with TransactionFixture('0 1') as f:
   result=f.client(f.request('set_enabled',enabled=True));self.assertEqual(result.returncode,0,result.stdout+result.stderr);self.assertIn('restart',f.actions())
 def test_inactive_save_and_activation_use_different_node_resolver_validation(self):
  with TransactionFixture() as f:
   cfg=f.config();cfg['node1']['node_domain_resolver']='absent-dns';f.write(cfg)
   p={k:v for k,v in cfg['profile_custom'].items() if not k.startswith('.')};p.update(id='profile_other',label='Unbound DNS draft')
   result=f.client(f.request('save_profile',profile=p));self.assertEqual(result.returncode,0,result.stdout+result.stderr)
   before=f.config();result=f.client(f.request('activate_profile',id='profile_other'));self.assertNotEqual(result.returncode,0);self.assertIn('resolver',result.stdout);self.assertEqual(f.config(),before)

 def test_invalid_request_with_missing_resources_returns_structured_stage_error(self):
  with TransactionFixture() as f:
   (f.path/'data/resources/cn-ip/current').unlink()
   for request in [f.request('activate_profile',id='profile_unknown'),f.request('save_profile',profile={'id':'profile_custom','label':'Broken','template':'custom','sniff':'1','main_node':'nil','native':'{bad json'})]:
    before=f.config();result=f.client(request)
    self.assertNotEqual(result.returncode,0);self.assertIn('error',json.loads(result.stdout));self.assertEqual(f.config(),before);self.assertEqual(f.actions(),[])

 def test_atomic_delete_nodes_checks_latest_active_profile_and_runtime_guard(self):
  with TransactionFixture('1 0') as f:
   cfg=f.config()
   cfg['active_node']={'.type':'node','type':'socks','address':'192.0.2.11','port':'1080','label':'ActiveNode'}
   cfg['profile_custom']['main_node']='active_node'
   cfg['unused']={'.type':'node','type':'socks','address':'192.0.2.12','port':'1080','label':'Unused'}
   cfg['inactive_only']={'.type':'node','type':'socks','address':'192.0.2.13','port':'1080','label':'InactiveOnly'}
   cfg['profile_inactive']={**cfg['profile_custom'],'label':'Inactive','main_node':'inactive_only'}
   f.write(cfg);before=f.config()
   # Simulate cross-tab profile activation moving 'active_node' into active profile while node tab is stale.
   r=f.client({'operation':'delete_nodes','ids':['active_node'],'allow_inactive':True})
   self.assertNotEqual(r.returncode,0);self.assertIn('still referenced',r.stdout);self.assertEqual(f.config(),before)
   # Inactive profile deletion requires allow_inactive=True and returns structured inactive_references list.
   r=f.client({'operation':'delete_nodes','ids':['inactive_only'],'allow_inactive':False})
   self.assertNotEqual(r.returncode,0);payload=json.loads(r.stdout)
   self.assertEqual(payload.get('code'),'inactive_references')
   self.assertEqual(payload.get('inactive_references'),['Inactive · main_node'])
   self.assertEqual(f.config(),before)
   # Stale confirmation list missing a newly added inactive reference must also be rejected.
   r=f.client({'operation':'delete_nodes','ids':['inactive_only'],'allow_inactive':True,'confirmed_inactive':['Other · main_node']})
   self.assertNotEqual(r.returncode,0);self.assertEqual(json.loads(r.stdout).get('code'),'inactive_references')
   self.assertEqual(f.config(),before)
   r=f.client({'operation':'delete_nodes','ids':['unused','inactive_only'],'allow_inactive':True,'confirmed_inactive':['Inactive · main_node']})
   self.assertEqual(r.returncode,0,r.stdout+r.stderr)
   self.assertNotIn('unused',f.config());self.assertNotIn('inactive_only',f.config());self.assertEqual(f.actions(),[])
  with TransactionFixture('0 0') as f:
   before=f.config();r=f.client(f.request('set_enabled',enabled=True),SFO_TEST_HOMEPROXY_RUNNING='1')
   self.assertNotEqual(r.returncode,0);self.assertIn('HomeProxy is currently running',r.stdout);self.assertEqual(f.config(),before)
   # Also block when HomeProxy sing-box process is present in /proc cmdline even if ubus state is absent.
   proc_dir=f.path/'proc';(proc_dir/'4321').mkdir(parents=True)
   (proc_dir/'4321/cmdline').write_bytes(b'/usr/bin/sing-box\x00run\x00--config\x00/var/run/homeproxy/sing-box-c.json\x00')
   r=f.client(f.request('set_enabled',enabled=True),SFO_PROC_ROOT=str(proc_dir))
   self.assertNotEqual(r.returncode,0);self.assertIn('HomeProxy is currently running',r.stdout);self.assertEqual(f.config(),before)
