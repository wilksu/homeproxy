"""Preset semantics, custom preservation and the boundary of router-owned fields."""
import json, os, subprocess, unittest
from support.ucode import ROOT, UCODE

@unittest.skipUnless(UCODE,'UCODE required')
class PolicyTests(unittest.TestCase):
 def policy(self,profile,native=None,extra=None,parameters=None):
  data={'config':{'active_policy':'profile_custom'},'profile_custom':{'.type':'policy_profile','template':profile,'native':json.dumps(native) if native is not None else None},'control':{}}
  for section,values in (extra or {}).items():data['profile_custom' if section=='config' else section].update(values)
  code='import{policyFor,requiresChinaIP}from"policy";const data='+json.dumps(data)+';const u={get:(c,s,k)=>data[s]?.[k],get_all:(c,s)=>data[s]};try{printf("%J",{...policyFor(u,null,'+json.dumps(parameters)+'),needsIP:requiresChinaIP(u)});}catch(e){printf("%J",{error:""+e});}'
  r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),'-e',code],capture_output=True,text=True)
  self.assertEqual(r.returncode,0,r.stderr);return json.loads(r.stdout)
 def test_presets_share_native_model_and_ignore_custom_override(self):
  for profile,final,dnsfinal in [('global','main-out','proxy-dns'),('gfwlist','direct-out','default-dns'),('bypass_mainland_china','main-out','proxy-dns'),('proxy_mainland_china','direct-out','default-dns')]:
   with self.subTest(profile=profile):
    result=self.policy(profile,{'route':{'final':'evil'}})
    self.assertTrue(result['readonly']);p=result['policy']
    self.assertEqual(p['route']['final'],final);self.assertEqual(p['dns']['final'],dnsfinal)
    self.assertTrue(p['dns']['reverse_mapping'])
    remote=[r for r in p['route']['rule_set'] if r['type']=='remote']
    self.assertEqual(len(remote),0 if profile=='global' else 1)
    for r in remote:self.assertEqual(r['format'],'binary');self.assertEqual(r['http_client'],'rule-download');self.assertTrue(r['initial_path'].endswith('.srs'))
    if remote:self.assertEqual(p['http_clients'][0]['detour'],'main-out')
    local=[r for r in p['route']['rule_set'] if r['type']=='local']
    self.assertEqual(bool(local),profile in ['bypass_mainland_china','proxy_mainland_china'])
    self.assertEqual(result['needsIP'],bool(local))
 def test_custom_policy_preserves_native_nested_fields(self):
  p=self.policy('custom')['policy'];p['route']['rules']=[{'type':'logical','mode':'or','rules':[{'domain_suffix':['example.test'],'invert':False},{'ip_cidr':['192.0.2.0/24']}],'action':'reject'}]
  p['dns'].update(disable_cache=False,rules=[])
  result=self.policy('custom',p)
  self.assertFalse(result['readonly']);self.assertEqual(result['policy'],p)
  self.assertFalse(result['needsIP']);self.assertTrue(self.policy('custom',p,{'control':{'bypass_cn_traffic':'1'}})['needsIP'])
 def test_router_owned_sections_and_bad_shapes_are_rejected(self):
  baseline=self.policy('custom')['policy']
  for key in ['inbounds','outbounds','endpoints','experimental','log','services']:
   self.assertIn('cannot own',self.policy('custom',{**baseline,key:[]})['error'])
  for key in ['route','dns']:
   self.assertIn('object',self.policy('custom',{**baseline,key:[]})['error'])
  self.assertIn('final',self.policy('custom',{'route':{},'dns':{}})['error'])
  self.assertIn('Unknown',self.policy('old-native-mode')['error'])
 def test_dns_parameters_support_ipv6_tls_and_https_ports(self):
  for address,host,port in [('8.8.8.8:5353','8.8.8.8',5353),('[2606:4700:4700::1111]:53','2606:4700:4700::1111',53),('2606:4700:4700::1111','2606:4700:4700::1111',None)]:
   server=self.policy('global',extra={'config':{'dns_server':address}})['policy']['dns']['servers'][1]
   self.assertEqual(server['server'],host);self.assertEqual(server.get('server_port'),port)
  p=self.policy('global',extra={'config':{'dns_server':'https://[2606:4700:4700::1111]:8443/custom','china_dns_server':'tls://dns.example:853'}})['policy']
  self.assertEqual(p['dns']['servers'][1],{'type':'https','tag':'proxy-dns','server':'2606:4700:4700::1111','server_port':8443,'path':'/custom','detour':'main-out'})
  self.assertEqual(p['dns']['servers'][0]['type'],'tls')
  self.assertIn('Invalid',self.policy('global',extra={'config':{'dns_server':'file:///etc/passwd'}})['error'])

 def test_preview_parameters_override_saved_values_without_mutating_uci(self):
  result=self.policy('bypass_mainland_china',extra={'config':{'dns_server':'8.8.8.8','china_dns_server':'223.5.5.5'}},parameters={'dns_server':'https://1.0.0.1/custom','china_dns_server':'119.29.29.29'})
  self.assertEqual(result['policy']['dns']['servers'][1]['server'],'1.0.0.1')
  self.assertEqual(result['policy']['dns']['servers'][1]['path'],'/custom')
  self.assertEqual(result['policy']['dns']['servers'][0]['server'],'119.29.29.29')
  for parameters in [{'dns_server':''},{'dns_server':[]},{'native':'{}'},[],{'dns_server':'x'*2049}]:
   with self.subTest(parameters=parameters): self.assertIn('error',self.policy('global',parameters=parameters))
