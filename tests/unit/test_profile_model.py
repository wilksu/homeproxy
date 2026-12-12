"""Core settings are global; profiles own policy settings and sniffing."""
import copy,json,os,pathlib,subprocess,tempfile,unittest
from test_generator import BASE,ROOT,UCODE
class ProfileModelTests(unittest.TestCase):
 def probe(self,code,config=None):
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp);source=p/'source.json';source.write_text(json.dumps(config or self.config()));script=p/'probe.uc'
   script.write_text("import {cursor} from 'uci';import {catalog,readProfile,activeProfile,coreConfig,coreDefaults,validateCore,coreApply,profileApply,validateProfile,writeProfile,effectiveProfile,same} from 'profile_model';const u=cursor();"+code)
   r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),str(script)],capture_output=True,text=True,env={**os.environ,'SFO_TEST_UCI':str(source)},timeout=10)
   self.assertEqual(r.returncode,0,r.stderr);return json.loads(r.stdout)
 def config(self):
  c=copy.deepcopy(BASE);c['profile_custom']['template']='custom'
  for p in c.values():
   if p.get('.type')=='policy_profile' and p.get('template')!='custom':p['main_node']='node1'
  return c
 def test_factory_defaults_have_global_environment_and_five_clean_profiles(self):
  from test_generator import factory_config
  c=factory_config();self.assertEqual(c['config']['active_policy'],'preset_bypass_mainland_china')
  self.assertNotIn('routing',c);self.assertNotIn('policy',c);self.assertNotIn('schema_version',c['config'])
  profiles=[p for p in c.values() if p.get('.type')=='policy_profile'];self.assertEqual(len(profiles),5)
  for p in profiles:self.assertEqual(p['main_node'],'nil');self.assertEqual(p['sniff'],'1');self.assertNotIn('core',p)
  r=self.probe("print(sprintf('%J',{catalog:catalog(u),core:coreConfig(u)}));",c)
  self.assertEqual(len(r['core']),9);self.assertNotIn('sniff',r['core'])
  self.assertEqual(r['core']['udp_timeout'],'');self.assertEqual(r['core']['udp_nat_max'],'')
  self.assertEqual(r['core']['bind_interface'],'');self.assertNotIn('listen_interfaces',c['control'])
 def test_udp_runtime_defaults_and_uint32_boundaries(self):
  r=self.probe("const valid=[],invalid=[];for(let key in ['udp_timeout','udp_nat_max']){for(let value in ['','0','300','4294967295'])push(valid,validateCore({[key]:value})[key]);for(let value in ['-1','1.2','abc',' 1','4294967296',1,false,null]){try{validateCore({[key]:value});push(invalid,false);}catch(e){push(invalid,true);}}}print(sprintf('%J',{valid,invalid,defaults:validateCore({})}));")
  self.assertEqual(r['valid'],['','0','300','4294967295']*2);self.assertEqual(r['invalid'],[True]*16)
  self.assertEqual(r['defaults']['udp_timeout'],'');self.assertEqual(r['defaults']['udp_nat_max'],'')
 def test_sniff_changes_are_local_and_never_copy_global_core_settings(self):
  r=self.probe("const p=readProfile(u,'profile_custom');p.sniff='0';writeProfile(u,validateProfile(u,p));print(sprintf('%J',{profile:readProfile(u,p.id),other:readProfile(u,'preset_global'),core:coreConfig(u),raw:u.get_all('sfo',p.id)}));")
  self.assertEqual(r['profile']['sniff'],'0');self.assertEqual(r['other']['sniff'],'1');self.assertNotIn('core',r['raw']);self.assertEqual(r['core']['proxy_mode'],'redirect_tproxy')
 def test_builtin_rules_and_profile_ids_are_immutable(self):
  r=self.probe("const p=readProfile(u,'preset_global');const failures=[];for(let patch in [{native:'{}'},{template:'custom'},{id:'node1'},{label:'changed'}]){try{validateProfile(u,{...p,...patch});push(failures,false);}catch(e){push(failures,true);}}print(sprintf('%J',failures));")
  self.assertEqual(r,[True]*4)
 def test_preset_parameters_and_runtime_are_editable_but_rule_structure_is_not(self):
  r=self.probe("const p=readProfile(u,'preset_global');p.dns_server='https://1.0.0.1:444/dns-query';p.china_dns_server='119.29.29.29';p.sniff='0';writeProfile(u,validateProfile(u,p));const failures=[];for(let patch in [{native:'{}'},{rules:[]},{template:'custom'},{core:{log_level:'error'}},{dns_server:'ftp://dns.example'}]){try{validateProfile(u,{...p,...patch});push(failures,false);}catch(e){push(failures,true);}}print(sprintf('%J',{profile:readProfile(u,p.id),failures}));")
  self.assertEqual(r['failures'],[True]*5);self.assertEqual(r['profile']['dns_server'],'https://1.0.0.1:444/dns-query');self.assertEqual(r['profile']['china_dns_server'],'119.29.29.29');self.assertEqual(r['profile']['sniff'],'0');self.assertIsNone(r['profile']['native'])
 def test_unknown_nested_fields_false_zero_and_http_clients_roundtrip(self):
  r=self.probe("const p=readProfile(u,'profile_custom'),native=json(p.native);native.route.rules=[{type:'logical',mode:'or',rules:[{domain:['x.test'],action:'route',outbound:'direct-out',invert:false,future:0}]}];native.http_clients=[{tag:'client',detour:'direct-out',future:{value:false}}];native.dns.cache_capacity=0;p.native=sprintf('%J',native);writeProfile(u,validateProfile(u,p));print(sprintf('%J',json(readProfile(u,p.id).native))); ")
  self.assertEqual(r['route']['rules'][0]['rules'][0]['future'],0);self.assertIs(r['route']['rules'][0]['rules'][0]['invert'],False);self.assertIs(r['http_clients'][0]['future']['value'],False);self.assertEqual(r['dns']['cache_capacity'],0)
 def test_references_and_core_types_rejected_before_saving(self):
  r=self.probe("const p=readProfile(u,'profile_custom'),failures=[];for(let native in [{route:{final:'cfg-missing-out',rules:[]},dns:{final:'d',servers:[{tag:'d',type:'local'}]}},{route:{final:'direct-out',rules:[{rule_set:'missing',action:'route',outbound:'direct-out'}]},dns:{final:'d',servers:[{tag:'d',type:'local'}]}}]){try{validateProfile(u,{...p,native:sprintf('%J',native)});push(failures,false);}catch(e){push(failures,true);}}try{validateProfile(u,{...p,sniff:false});push(failures,false);}catch(e){push(failures,true);}print(sprintf('%J',failures));")
  self.assertEqual(r,[True]*3)
 def test_metadata_and_json_formatting_are_not_effective_core_changes(self):
  r=self.probe("const p=readProfile(u,'profile_custom');print(sprintf('%J',same(effectiveProfile(p),effectiveProfile({...p,label:'new name',native:sprintf('%J',json(p.native))}))));")
  self.assertTrue(r)

 def test_preview_reads_profile_catalog_and_remains_read_only(self):
  cfg=copy.deepcopy(BASE);cfg['config']['active_policy']='preset_global'
  cfg['preset_global']={'.type':'policy_profile','template':'global','label':'Global proxy','dns_server':'1.0.0.1'}
  custom=json.loads(BASE['profile_custom']['native']);custom['dns']['cache_capacity']=123
  cfg['profile_custom']={'.type':'policy_profile','template':'custom','native':json.dumps(custom)}
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp);source=p/'source.json';source.write_text(json.dumps(cfg));original=source.read_bytes()
   for profile in ['global','custom']:
    r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),str(ROOT/'root/etc/sfo/scripts/policy_preview.uc'),profile,'{}'],capture_output=True,text=True,env={**os.environ,'SFO_TEST_UCI':str(source)},timeout=10)
    self.assertEqual(r.returncode,0,r.stderr);result=json.loads(r.stdout)['policy']
    if profile=='custom':self.assertEqual(result,custom)
    else:self.assertEqual(result['dns']['servers'][1]['server'],'1.0.0.1')
   self.assertEqual(source.read_bytes(),original)

 def test_inactive_validation_allows_dangling_external_ids_but_activation_rejects_them(self):
  result=self.probe("const p=readProfile(u,'profile_custom'),native=json(p.native);native.route.final='cfg-gone-out';p.main_node='gone';p.native=sprintf('%J',native);const saved=validateProfile(u,p,false);let strict=false;try{validateProfile(u,p,true);}catch(e){strict=true;}print(sprintf('%J',{saved,strict}));")
  self.assertEqual(result['saved']['main_node'],'gone');self.assertIn('cfg-gone-out',result['saved']['native']);self.assertTrue(result['strict'])

 def test_inactive_validation_still_rejects_internal_tag_errors_and_dns_cycles(self):
  result=self.probe("const p=readProfile(u,'profile_custom'),failures=[];for(let value in [{route:{final:'cfg-gone-out',rules:[{rule_set:'absent'}]},dns:{servers:[{tag:'d',type:'local'}],final:'d'}},{route:{final:'cfg-gone-out'},dns:{servers:[{tag:'d',type:'local',domain_resolver:'d'}],final:'d'}},{route:{final:'cfg-gone-out'},dns:{servers:[{tag:'d',type:'local',http_client:'absent'}],final:'d'}}]){try{validateProfile(u,{...p,native:sprintf('%J',value)},false);push(failures,false);}catch(e){push(failures,true);}}print(sprintf('%J',failures));")
  self.assertEqual(result,[True,True,True])

 def test_activation_checks_node_resolvers_through_groups_and_detours(self):
  result=self.probe("const p=readProfile(u,'profile_custom');u.set('sfo','node1','node_domain_resolver','missing-dns');u.set('sfo','group','node');u.set('sfo','group','type','selector');u.set('sfo','group','group_nodes',['node1']);p.main_node='group';const failures=[];try{validateProfile(u,p,true);push(failures,false);}catch(e){push(failures,true);}try{validateProfile(u,p,false);push(failures,false);}catch(e){push(failures,true);}print(sprintf('%J',failures));")
  self.assertEqual(result,[True,False])

 def test_activation_checks_detour_resolver_and_implicit_strategy_resolver(self):
  c=self.config();c['node1']['node_detour']='upstream';c['upstream']={'.type':'node','type':'socks','node_domain_resolver':'gone','address':'192.0.2.2','port':'1080'}
  result=self.probe("const p=readProfile(u,'profile_custom'),failures=[];try{validateProfile(u,p,true);push(failures,false);}catch(e){push(failures,true);}u.delete('sfo','node1','node_detour');u.set('sfo','node1','node_domain_strategy','prefer_ipv4');const native=json(p.native);native.dns={servers:[{type:'local',tag:'d'}],final:'d'};native.route.default_domain_resolver='d';p.native=sprintf('%J',native);try{validateProfile(u,p,true);push(failures,false);}catch(e){push(failures,true);}validateProfile(u,p,false);print(sprintf('%J',failures));",c)
  self.assertEqual(result,[True,True])

 def test_inactive_dns_http_client_resolver_cycle_is_rejected(self):
  result=self.probe("const p=readProfile(u,'profile_custom');p.native=sprintf('%J',{route:{final:'cfg-gone-out'},dns:{servers:[{type:'https',tag:'d',server:'dns.test',http_client:'c'}],final:'d'},http_clients:[{tag:'c',domain_resolver:{server:'d'}}]});try{validateProfile(u,p,false);}catch(e){print(sprintf('%J',''+e));exit(0);}die('Cycle accepted');")
  self.assertIn('DNS resolver cycle',result)

 def test_inactive_validation_rejects_nonstring_outbound_references(self):
  result=self.probe("const p=readProfile(u,'profile_custom'),native=json(p.native),failures=[];for(let n in [{...native,route:{...native.route,final:1}},{...native,http_clients:[{tag:'c',detour:['cfg-gone-out']}]},{...native,http_clients:[{tag:'c',detour:0}]}]){try{validateProfile(u,{...p,native:sprintf('%J',n)},false);push(failures,false);}catch(e){push(failures,true);}}print(sprintf('%J',failures));")
  self.assertEqual(result,[True,True,True])
