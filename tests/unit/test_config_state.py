"""Independent semantic revisions and pending UCI changes use operation scope."""
import copy,json,os,pathlib,subprocess,tempfile,unittest
from test_generator import BASE,ROOT,UCODE

class ConfigStateTests(unittest.TestCase):
 def probe(self,code,config=None,pending=None):
  with tempfile.TemporaryDirectory() as tmp:
   source=pathlib.Path(tmp)/'uci.json';source.write_text(json.dumps(config or BASE))
   result=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),'-e',"import{cursor}from'uci';import{revisions,checkRevision,checkPending,needsChinaResource}from'config_state';const u=cursor();"+code],env={**os.environ,'SFO_TEST_UCI':str(source),'SFO_TEST_PENDING':json.dumps(pending or [])},capture_output=True,text=True)
   self.assertEqual(result.returncode,0,result.stderr);return json.loads(result.stdout)
 def test_nodes_and_server_changes_do_not_change_other_section_revisions(self):
  result=self.probe("const before=revisions(u);u.set('sfo','node1','label','fresh');u.set('sfo','server','log_level','debug');const after=revisions(u);print(sprintf('%J',{before,after}));")
  self.assertNotEqual(result['before']['nodes'],result['after']['nodes'])
  for key in ['core','control','active','profile:profile_custom']:self.assertEqual(result['before'][key],result['after'][key])
 def test_profile_and_core_revisions_change_independently(self):
  result=self.probe("const before=revisions(u);u.set('sfo','profile_custom','sniff','0');u.set('sfo','config','log_level','debug');const after=revisions(u);print(sprintf('%J',{before,after}));")
  for key in ['core','profile:profile_custom']:self.assertNotEqual(result['before'][key],result['after'][key])
  for key in ['control','active','nodes','profile:preset_global']:self.assertEqual(result['before'][key],result['after'][key])
 def test_revisions_reject_same_target_staleness_but_allow_other_target_edits(self):
  result=self.probe("const expected=revisions(u);u.set('sfo','node1','label','fresh');checkRevision(u,{operation:'save_core',revisions:expected});u.set('sfo','config','log_level','debug');let conflict=false;try{checkRevision(u,{operation:'save_core',revisions:expected});}catch(e){conflict=true;}checkRevision(u,{operation:'save_access',revisions:expected});print(sprintf('%J',conflict));")
  self.assertTrue(result)
 def test_pending_changes_block_only_overlapping_options_or_sections(self):
  for pending,expected in [([['set','server','log_level','debug']],[]),([['set','config','log_level','debug']],['save_core']),([['set','control','proxy_self','0']],['save_access']),([['set','config','active_policy','preset_global']],['activate_profile']),([['set','profile_custom','sniff','0']],['save_profile','activate_profile'])]:
   result=self.probe("const blocked=[];for(let op in ['save_core','save_access','save_profile','activate_profile']){try{checkPending(u,{operation:op,id:'profile_custom'});}catch(e){push(blocked,op);}}print(sprintf('%J',blocked));",pending=pending)
   self.assertEqual(result,expected)

 def test_resource_preflight_defers_unknown_activation_to_structured_stage_validation(self):
  result=self.probe("print(sprintf('%J',needsChinaResource(u,{operation:'activate_profile',id:'profile_unknown'})));")
  self.assertFalse(result)
 def test_resource_preflight_defers_malformed_native_json_even_with_bypass_enabled(self):
  result=self.probe("u.set('sfo','control','bypass_cn_traffic','1');const results=[];for(let operation in ['save_profile','activate_profile'])push(results,needsChinaResource(u,{operation,profile:{id:'profile_custom',template:'custom',native:'{bad json'}}));print(sprintf('%J',results));")
  self.assertEqual(result,[False,False])
 def test_resource_preflight_still_detects_valid_presets_and_custom_resources(self):
  result=self.probe("const results=[needsChinaResource(u,{operation:'activate_profile',id:'preset_bypass_mainland_china'})];push(results,needsChinaResource(u,{operation:'activate_profile',profile:{id:'profile_custom',template:'custom',native:sprintf('%J',{route:{final:'direct-out',rule_set:[{tag:'cn',type:'local',path:'/etc/sfo/resources/cn-ip/current/rules.srs'}]},dns:{final:'d',servers:[{tag:'d',type:'local'}]}})}}));print(sprintf('%J',results));")
  self.assertEqual(result,[True,True])
