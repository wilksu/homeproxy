"""Subscription fetch/rebase and activation preserve unrelated configuration and service state."""
import copy,json,unittest
from support.transactions import TransactionFixture,OLD,NEW,GROUP

class TransactionTests(unittest.TestCase):
 def test_direct_and_proxy_fetches_never_stop_service_before_commit(self):
  for state in ['0 0','0 1','1 0','1 1']:
   for proxy in ['0','1']:
    with self.subTest(state=state,proxy=proxy),TransactionFixture(state) as f:
     cfg=f.config();cfg['subscription']['update_via_proxy']=proxy;f.write(cfg);before=f.config()
     result=f.subscription();self.assertEqual(result.returncode,0,result.stdout+result.stderr)
     self.assertNotIn(OLD,f.config());self.assertIn(NEW,f.config());self.assertNotIn('stop',f.actions())
     self.assertEqual(f.actions(),['check_client','restart_core'] if state.startswith('1') else [])
     self.assertEqual({k:v for k,v in before.items() if v.get('.type')!='node'},{k:v for k,v in f.config().items() if v.get('.type')!='node'})
 def test_inactive_dangling_ids_are_preserved_and_active_or_group_references_block(self):
  for owner in ['inactive','active','group','cross-source']:
   with self.subTest(owner=owner),TransactionFixture() as f:
    cfg=f.config()
    if owner in ['inactive','active']:
     cfg['profile_other']={**cfg['profile_custom'],'label':'Saved plan','main_node':OLD,'native':json.dumps({'route':{'final':'cfg-'+OLD+'-out'},'dns':{'servers':[{'type':'local','tag':'d'}],'final':'d'}})}
     if owner=='active':cfg['config']['active_policy']='profile_other'
    else:cfg['group']={'.type':'node','type':'selector','group_nodes':[OLD],**({'grouphash':'different'} if owner=='cross-source' else {})}
    f.write(cfg);before=f.config();result=f.subscription()
    self.assertEqual(result.returncode==0,owner=='inactive',result.stdout+result.stderr)
    if owner=='inactive':self.assertEqual(f.config()['profile_other'],before['profile_other']);self.assertNotIn(OLD,f.config())
    else:self.assertEqual(f.config(),before)
 def test_fetch_and_activation_failures_preserve_original_nodes(self):
  for failure in ['fetch','validation','activation','exit']:
   with self.subTest(failure=failure),TransactionFixture() as f:
    before=f.config();result=f.subscription(FAILURE=failure)
    self.assertNotEqual(result.returncode,0,result.stdout);self.assertEqual(f.config(),before)
    self.assertNotIn('stop',f.actions());self.assertNotIn('restart',f.actions())
 def test_filtering_cannot_remove_member_of_surviving_same_source_group(self):
  with TransactionFixture() as f:
   cfg=f.config();cfg['subscription'].update(filter_nodes='blacklist',filter_keywords=['member']);f.write(cfg);before=f.config()
   (f.path/'feed').write_text(json.dumps({'outbounds':[{'type':'socks','tag':'member','server':'192.0.2.8','server_port':1080},{'type':'selector','tag':'group','outbounds':['member']}]}))
   result=f.subscription();self.assertNotEqual(result.returncode,0,result.stdout+result.stderr);self.assertEqual(f.config(),before)
   self.assertIn('filtering removed a referenced node',(f.path/'run/homeproxy.log').read_text())
