"""Native profiles own core settings while access and node data remain global."""
import copy,json,os,pathlib,subprocess,tempfile,unittest
from test_generator import BASE,ROOT,UCODE
class ProfileModelTests(unittest.TestCase):
 def probe(self,code,config=None):
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp);source=p/'source.json';source.write_text(json.dumps(config or BASE));script=p/'probe.uc'
   script.write_text("import {cursor} from 'uci';import {initializeProfiles,catalog,readProfile,activeProfile,effectiveCursor,validateProfile,writeProfile,effectiveProfile,same} from 'profile_model';const u=cursor();initializeProfiles(u);"+code)
   r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/homeproxy/scripts/*.uc'),str(script)],capture_output=True,text=True,env={**os.environ,'HP_TEST_UCI':str(source)},timeout=10)
   self.assertEqual(r.returncode,0,r.stderr);return json.loads(r.stdout)
 def test_catalog_retains_custom_native_and_all_core_settings(self):
  c=copy.deepcopy(BASE);c['control']={'.type':'homeproxy','bind_interface':'eth0','bypass_ipv4':['198.51.100.0/24']};c['routing']['udp_timeout']='0';c['config']['sniff']='0'
  r=self.probe("print(sprintf('%J',{catalog:catalog(u),node:u.get_all('homeproxy','node1'),access:u.get_all('homeproxy','control')}));",c)
  self.assertEqual(len(r['catalog']['profiles']),5);custom=next(p for p in r['catalog']['profiles'] if p['template']=='custom');self.assertEqual(custom['native'],c['policy']['native']);self.assertEqual(custom['core']['sniff'],'0');self.assertEqual(custom['core']['udp_timeout'],'0');self.assertEqual(custom['core']['bind_interface'],'eth0');self.assertNotIn('bind_interface',r['access']);self.assertEqual(r['access']['bypass_ipv4'],c['control']['bypass_ipv4'])
 def test_effective_cursor_uses_selected_profile_without_mutating_other_records(self):
  r=self.probe("const p=readProfile(u,'profile_custom');p.core.proxy_mode='tun';p.core.ipv6_support='0';p.core.bind_interface='eth9';const c=effectiveCursor(u,p);print(sprintf('%J',{mode:c.get('homeproxy','config','proxy_mode'),ipv6:c.get('homeproxy','config','ipv6_support'),bind:c.get('homeproxy','control','bind_interface'),actual:activeProfile(u).core.proxy_mode}));")
  self.assertEqual(r,{'mode':'tun','ipv6':'0','bind':'eth9','actual':'redirect_tproxy'})
 def test_builtin_rules_and_profile_ids_are_immutable(self):
  r=self.probe("const p=readProfile(u,'preset_global');const failures=[];for(let patch in [{native:'{}'},{template:'custom'},{id:'node1'},{label:'changed'}]){try{validateProfile(u,{...p,...patch});push(failures,false);}catch(e){push(failures,true);}}print(sprintf('%J',failures));")
  self.assertEqual(r,[True]*4)
 def test_preset_parameters_and_runtime_are_editable_but_rule_structure_is_not(self):
  r=self.probe("const p=readProfile(u,'preset_global');p.dns_server='https://1.0.0.1:444/dns-query';p.china_dns_server='119.29.29.29';p.core.log_level='error';writeProfile(u,validateProfile(u,p));const failures=[];for(let patch in [{native:'{}'},{rules:[]},{template:'custom'},{core:{...p.core,future:'1'}},{dns_server:'ftp://dns.example'}]){try{validateProfile(u,{...p,...patch});push(failures,false);}catch(e){push(failures,true);}}print(sprintf('%J',{profile:readProfile(u,p.id),failures}));")
  self.assertEqual(r['failures'],[True]*5);self.assertEqual(r['profile']['dns_server'],'https://1.0.0.1:444/dns-query');self.assertEqual(r['profile']['china_dns_server'],'119.29.29.29');self.assertEqual(r['profile']['core']['log_level'],'error');self.assertIsNone(r['profile']['native'])
 def test_unknown_nested_fields_false_zero_and_http_clients_roundtrip(self):
  r=self.probe("const p=readProfile(u,'profile_custom'),native=json(p.native);native.route.rules=[{type:'logical',mode:'or',rules:[{domain:['x.test'],action:'route',outbound:'direct-out',invert:false,future:0}]}];native.http_clients=[{tag:'client',detour:'direct-out',future:{value:false}}];native.dns.cache_capacity=0;p.native=sprintf('%J',native);writeProfile(u,validateProfile(u,p));print(sprintf('%J',json(readProfile(u,p.id).native))); ")
  self.assertEqual(r['route']['rules'][0]['rules'][0]['future'],0);self.assertIs(r['route']['rules'][0]['rules'][0]['invert'],False);self.assertIs(r['http_clients'][0]['future']['value'],False);self.assertEqual(r['dns']['cache_capacity'],0)
 def test_references_and_core_types_rejected_before_saving(self):
  r=self.probe("const p=readProfile(u,'profile_custom'),failures=[];for(let native in [{route:{final:'cfg-missing-out',rules:[]},dns:{final:'d',servers:[{tag:'d',type:'local'}]}},{route:{final:'direct-out',rules:[{rule_set:'missing',action:'route',outbound:'direct-out'}]},dns:{final:'d',servers:[{tag:'d',type:'local'}]}}]){try{validateProfile(u,{...p,native:sprintf('%J',native)});push(failures,false);}catch(e){push(failures,true);}}try{validateProfile(u,{...p,core:{...p.core,sniff:false}});push(failures,false);}catch(e){push(failures,true);}print(sprintf('%J',failures));")
  self.assertEqual(r,[True]*3)
 def test_metadata_and_json_formatting_are_not_effective_core_changes(self):
  r=self.probe("const p=readProfile(u,'profile_custom');print(sprintf('%J',same(effectiveProfile(p),effectiveProfile({...p,label:'new name',native:sprintf('%J',json(p.native))}))));")
  self.assertTrue(r)

 def test_preview_reads_profile_catalog_and_remains_read_only(self):
  cfg=copy.deepcopy(BASE);cfg['config']['active_policy']='preset_global'
  cfg['preset_global']={'.type':'policy_profile','template':'global','label':'Global proxy','dns_server':'1.0.0.1','core':'{}'}
  custom=json.loads(BASE['policy']['native']);custom['dns']['cache_capacity']=123
  cfg['profile_custom']={'.type':'policy_profile','template':'custom','native':json.dumps(custom),'core':'{}'}
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp);source=p/'source.json';source.write_text(json.dumps(cfg));original=source.read_bytes()
   for profile in ['global','custom']:
    r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/homeproxy/scripts/*.uc'),str(ROOT/'root/etc/homeproxy/scripts/policy_preview.uc'),profile,'{}'],capture_output=True,text=True,env={**os.environ,'HP_TEST_UCI':str(source)},timeout=10)
    self.assertEqual(r.returncode,0,r.stderr);result=json.loads(r.stdout)['policy']
    if profile=='custom':self.assertEqual(result,custom)
    else:self.assertEqual(result['dns']['servers'][1]['server'],'1.0.0.1')
   self.assertEqual(source.read_bytes(),original)
