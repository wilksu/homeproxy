"""Run the actual ucode generators with fixture UCI/ubus and the pinned core.
UCODE=/path/ucode SING_BOX=/path/sing-box python3 -m unittest discover -s tests
No router settings or external network are changed by these checks.
"""
import copy,json,os,pathlib,shutil,subprocess,tempfile,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
UCODE=os.environ.get('UCODE',shutil.which('ucode') or '')
CORE=os.environ.get('SING_BOX',shutil.which('sing-box') or '')
def factory_config():
 import shlex
 cfg={};section=None
 for line in (ROOT/'root/etc/config/sfo').read_text().splitlines():
  fields=shlex.split(line,comments=True)
  if not fields:continue
  if fields[0]=='config':section=fields[2];cfg[section]={'.type':fields[1]}
  elif fields[0]=='option':cfg[section][fields[1]]=fields[2]
  elif fields[0]=='list':cfg[section].setdefault(fields[1],[]).append(fields[2])
 return cfg
BASE=factory_config()
BASE['config'].update(enabled='1',active_policy='profile_custom')
BASE['profile_custom'].update(main_node='node1',template='global',dns_server='8.8.8.8',native=json.dumps({'route':{'rules':[],'rule_set':[],'final':'cfg-node1-out','default_domain_resolver':'default-dns'},'dns':{'servers':[{'type':'local','tag':'default-dns'}],'rules':[],'final':'default-dns','reverse_mapping':True}}))
BASE['observability']['enabled']='0'
BASE['node1']={'.type':'node','type':'socks','address':'192.0.2.1','port':'1080','socks_version':'5'}
@unittest.skipUnless(UCODE and CORE,'UCODE and SING_BOX are required')
class GeneratorTests(unittest.TestCase):
 def generate(self,cfg,instance='client'):
  with tempfile.TemporaryDirectory() as tmp:
   tmp=pathlib.Path(tmp);mods=tmp/'modules';shutil.copytree(ROOT/'root/etc/sfo/scripts',mods)
   sfo=mods/'sfo.uc';s=(ROOT/'root/usr/share/ucode/sfo.uc').read_text().replace("'/etc/sfo'",repr(str(tmp))).replace("'/var/run/sfo'",repr(str(tmp)))
   # Fixture validation handles only types used by this controlled config.
   s=s.replace("const ret = system(`/sbin/validate_data ${shellQuote(datatype)} ${shellQuote(data)} 2>/dev/null`);\n\treturn (ret === 0);", "if (datatype === 'ip4addr') return !!match(data, /^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$/);\n\tif (datatype === 'ip6addr') return index(data, ':') >= 0;\n\treturn true;")
   sfo.write_text(s)
   h=mods/'config114.uc';h.write_text(h.read_text()
    .replace("'/etc/sfo/api.secret'",repr(str(tmp/'api.secret')))
    .replace("'/usr/share/sfo/compat.json'",repr(str(ROOT/'root/usr/share/sfo/compat.json'))))
   (tmp/'api.secret').write_text('0'*64)
   resource=tmp/'resources/cn-ip/current';resource.mkdir(parents=True)
   for seed in ['geosite-gfw.srs','geosite-geolocation-cn.srs']:shutil.copy(ROOT/'root/etc/sfo/resources'/seed,tmp/'resources'/seed)
   source=tmp/'ip.json';source.write_text(json.dumps({'version':3,'rules':[{'ip_cidr':['192.0.2.0/24','2001:db8::/32']}]}))
   subprocess.run([CORE,'rule-set','compile','--output',str(resource/'rules.srs'),str(source)],check=True,capture_output=True)
   (resource/'addresses.json').write_text(json.dumps({'ipv4':['192.0.2.0/24'],'ipv6':['2001:db8::/32']}))
   f=tmp/'uci.json';f.write_text(json.dumps(cfg));env={**os.environ,'SFO_TEST_UCI':str(f),'SFO_OUTPUT_DIR':str(tmp)}
   p=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(mods/'*.uc'),'-S',str(mods/f'generate_{instance}.uc')],capture_output=True,text=True,env=env)
   self.assertEqual(p.returncode,0,p.stderr)
   result=tmp/('sing-box-c.json' if instance=='client' else 'sing-box-s.json')
   p=subprocess.run([CORE,'check','-c',str(result)],capture_output=True,text=True)
   self.assertEqual(p.returncode,0,p.stderr)
   self.assertNotIn('deprecated',p.stderr.lower(),p.stderr)
   return json.loads(result.read_text())
 def test_profile_catalog_uses_active_runtime_and_ignores_dormant_invalid_native(self):
  c=copy.deepcopy(BASE)
  c['config']['active_policy']='profile_active'
  c['profile_active']={'.type':'policy_profile','label':'Active','template':'custom','main_node':'node1','sniff':'0','native':c['profile_custom']['native']}
  c['profile_dormant']={'.type':'policy_profile','label':'Dormant','template':'custom','native':'{bad json','sniff':'1'}
  c['config'].update(proxy_mode='redirect',log_level='error',ipv6_support='0')
  r=self.generate(c)
  self.assertEqual(r['log']['level'],'error')
  self.assertFalse(any(rule.get('action')=='sniff' for rule in r['route']['rules']))
  self.assertFalse(any(i['type']=='tun' for i in r['inbounds']))
  self.assertEqual(r['route']['final'],'cfg-node1-out')
 def test_unreferenced_main_group_is_validated_without_emitting_unused_dependencies(self):
  c=copy.deepcopy(BASE);c['profile_custom'].update(template='custom',main_node='group')
  native=json.loads(c['profile_custom']['native']);native['route']['final']='direct-out';c['profile_custom']['native']=json.dumps(native)
  c['group']={'.type':'node','type':'selector','group_nodes':['node1']}
  result=self.generate(c);self.assertEqual([n['tag'] for n in result['outbounds']],['direct-out'])
 def test_proxy_and_routing_modes(self):
  for routing in ['global','gfwlist','bypass_mainland_china','proxy_mainland_china','custom']:
   for proxy in ['redirect_tproxy','redirect_tun','tun']:
    with self.subTest(routing=routing,proxy=proxy):
     c=copy.deepcopy(BASE);c['config'].update(proxy_mode=proxy);c['profile_custom']['template']=routing
     r=self.generate(c)
     self.assertFalse(any('sniff' in i or 'sniff_override_destination' in i for i in r['inbounds']))
     self.assertTrue(any(x.get('action')=='sniff' for x in r['route']['rules']))
 def test_common_udp_settings(self):
  for mode in ['global','gfwlist','bypass_mainland_china','proxy_mainland_china','custom']:
   for proxy in ['redirect_tproxy','redirect_tun','tun']:
    with self.subTest(mode=mode,proxy=proxy):
     c=copy.deepcopy(BASE);c['config'].update(proxy_mode=proxy);c['profile_custom']['template']=mode
     c['config'].update(udp_mapping='address_dependent',udp_filtering='address_dependent',udp_nat_max='2048',udp_timeout='123')
     r=self.generate(c)
     ins=[i for i in r['inbounds'] if i['type'] in ['tproxy','tun']]
     self.assertTrue(ins)
     for i in ins:
      self.assertEqual(i['udp_mapping'],'address_dependent');self.assertEqual(i['udp_filtering'],'address_dependent')
      self.assertEqual(i['udp_nat_max'],2048);self.assertEqual(i['udp_timeout'],'123s')
 def test_empty_udp_defaults_use_300_seconds_and_null_session_limit(self):
  for proxy in ['redirect_tproxy','tun']:
   for maximum in ['', '0']:
    with self.subTest(proxy=proxy,maximum=maximum):
     c=copy.deepcopy(BASE);c['config'].update(proxy_mode=proxy,udp_timeout='',udp_nat_max=maximum)
     r=self.generate(c)
     for inbound in r['inbounds']:
      if inbound['type'] in ['tproxy','tun']:
       self.assertEqual(inbound['udp_timeout'],'300s');self.assertIsNone(inbound['udp_nat_max'])
 def test_disabled_udp_has_no_tproxy_listener(self):
  c=copy.deepcopy(BASE);c['config']['proxy_mode']='redirect'
  self.assertFalse(any(i['type']=='tproxy' for i in self.generate(c)['inbounds']))
 def test_fresh_defaults_custom_mode(self):
  import shlex
  cfg={};section=None
  for line in (ROOT/'root/etc/config/sfo').read_text().splitlines():
   fields=shlex.split(line,comments=True)
   if not fields:continue
   if fields[0]=='config':section=fields[2];cfg[section]={'.type':fields[1]}
   elif fields[0]=='option':cfg[section][fields[1]]=fields[2]
   elif fields[0]=='list':cfg[section].setdefault(fields[1],[]).append(fields[2])
  cfg['config']['active_policy']='profile_custom'
  result=self.generate(cfg)
  self.assertTrue(result['dns']['reverse_mapping'])
  self.assertEqual(result['route']['final'],'direct-out')
 def test_native_fakeip_uses_persistent_core_cache(self):
  c=copy.deepcopy(BASE);c['profile_custom']['template']='custom'
  p=json.loads(c['profile_custom']['native']);p['dns']['servers'].append({'type':'fakeip','tag':'fake','inet4_range':'198.18.0.0/15','inet6_range':'fdfe::/48'})
  p['dns']['rules']=[{'domain':['example.test'],'action':'route','server':'fake'}]
  c['profile_custom']['native']=json.dumps(p)
  result=self.generate(c)
  self.assertTrue(result['experimental']['cache_file']['store_fakeip'])
  self.assertEqual(result['dns'],p['dns'])
 def test_custom_dangling_subscription_references(self):
  for kind in ['default','rule','dns','download','group','detour']:
   with self.subTest(kind=kind):
    c=copy.deepcopy(BASE);c['profile_custom']['template']='custom'
    policy=json.loads(c['profile_custom']['native'])
    if kind=='default':policy['route']['final']='cfg-gone-out'
    elif kind=='rule':policy['route']['rules']=[{'domain':['example.test'],'action':'route','outbound':'cfg-gone-out'}]
    elif kind=='dns':policy['dns']['servers'][0]['detour']='cfg-gone-out'
    elif kind=='download':policy['http_clients']=[{'tag':'download','detour':'cfg-gone-out'}]
    elif kind=='group':c['node1']={'.type':'node','type':'selector','group_nodes':['gone']}
    elif kind=='detour':c['node1']['node_detour']='gone'
    c['profile_custom']['native']=json.dumps(policy)
    with self.assertRaisesRegex(AssertionError,'missing|Missing'):self.generate(c)
 def test_api(self):
  c=copy.deepcopy(BASE);c['observability']['enabled']='1';r=self.generate(c)
  api=r['experimental']['clash_api']
  self.assertEqual(api['external_controller'],'127.0.0.1:5334')
  self.assertEqual(api['secret'],'0'*64)
  self.assertNotIn('access_control_allow_private_network',api)
  c['observability'].update(external='1',listen='192.0.2.2',allowed_origins=['https://dashboard.example'])
  r=self.generate(c);api=r['experimental']['clash_api']
  self.assertEqual(api['external_controller'],'192.0.2.2:5334')
  self.assertEqual(api['access_control_allow_origin'],['https://dashboard.example'])
  self.assertIs(api['access_control_allow_private_network'],True)
 def test_native_api_and_clash_use_independent_listeners(self):
  cfg=copy.deepcopy(BASE)
  cfg['observability']['enabled']='1'
  self.assertFalse(any(s['type']=='api' for s in self.generate(cfg).get('services',[])))
  cfg['observability']['native_api']='1'
  result=self.generate(cfg)
  self.assertEqual(result['experimental']['clash_api']['external_controller'],'127.0.0.1:5334')
  self.assertEqual(result['services'],[{'type':'api','tag':'sfo-grpc','listen':'127.0.0.1',
   'listen_port':5336,'secret':'0'*64,'dashboard':False}])
  cfg['observability'].update(external='1',listen='192.0.2.2',native_server_port='15337')
  cfg['listener']={'.type':'server','enabled':'1','type':'mixed','address':'127.0.0.1','port':'16666'}
  result=self.generate(cfg,'server')
  self.assertEqual(result['experimental']['clash_api']['external_controller'],'192.0.2.2:5335')
  native=result['services'][0]
  self.assertEqual((native['listen'],native['listen_port']),('192.0.2.2',15337))
  self.assertEqual(native['access_control_allow_origin'],['https://sing-box-dashboard.sagernet.org'])
  self.assertIs(native['access_control_allow_private_network'],True)
 def test_local_dashboard_uses_the_pinned_assets_and_client_outbound(self):
  cfg=copy.deepcopy(BASE)
  cfg['observability'].update(enabled='1',native_api='1',native_dashboard='1')
  self.assertFalse(self.generate(cfg)['services'][0]['dashboard'])
  cfg['observability'].update(external='1',listen='192.0.2.2')
  result=self.generate(cfg)
  dashboard=result['services'][0]['dashboard']
  compat=json.loads((ROOT/'root/usr/share/sfo/compat.json').read_text())
  self.assertEqual(dashboard['path'],'/etc/sfo/dashboard/client')
  self.assertIn(compat['dashboard_commit']+'.zip',dashboard['download_url'])
  self.assertIn({'tag':dashboard['http_client'],'detour':result['route']['final']},result['http_clients'])
 def test_native_dns_and_nested_rules_survive_generation(self):
  c=copy.deepcopy(BASE);c['profile_custom']['template']='custom'
  policy=json.loads(c['profile_custom']['native'])
  rules=[{'domain_suffix':['corp.example'],'action':'evaluate','server':'default-dns','tag':'response','disable_cache':True},
   {'match_response':'response','ip_cidr':['192.0.2.0/24'],'action':'respond'}]
  policy['dns']['rules']=rules
  logical={'type':'logical','mode':'and','rules':[{'source_ip_cidr':['192.168.1.0/24']},{'domain_suffix':['corp.example'],'invert':True}],'action':'route','outbound':'direct-out'}
  policy['route']['rules']=[logical]
  c['profile_custom']['native']=json.dumps(policy)
  result=self.generate(c)
  self.assertEqual(result['dns']['rules'],rules)
  self.assertEqual(result['route']['rules'][-1],logical)
 def test_wireguard(self):
  c=copy.deepcopy(BASE);c['node1']={'.type':'node','type':'wireguard','address':'192.0.2.1','port':'51820','wireguard_local_address':['10.0.0.2/32'],'wireguard_private_key':'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=','wireguard_peer_public_key':'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='}
  r=self.generate(c);self.assertEqual(r['endpoints'][0]['type'],'wireguard')
 def test_servers(self):
  for protocol in ['socks','mixed','http','shadowsocks','vmess','vless','trojan','hysteria2','tuic','anytls']:
   with self.subTest(protocol=protocol):
    c=copy.deepcopy(BASE);c['server']={'.type':'sfo','enabled':'1'}
    c['listener']={'.type':'server','enabled':'1','type':protocol,'address':'127.0.0.1','port':'16666','uuid':'00000000-0000-4000-8000-000000000001','password':'test-password','username':'test','shadowsocks_encrypt_method':'aes-128-gcm'}
    if protocol in ['trojan','hysteria2','tuic','anytls']:
     c['listener'].update(tls='1',tls_acme='1',tls_acme_domain=['example.com'],tls_acme_email='test@example.com')
    if protocol=='vmess':c['listener']['vmess_alterid']='2'
    result=self.generate(c,'server')
    if protocol=='vmess':self.assertEqual(result['inbounds'][0]['users'][0]['alterId'],2)
 def test_tailscale_endpoint_and_direct_library_selection(self):
  c=copy.deepcopy(BASE);c['profile_custom']['template']='custom'
  c['node1']={'.type':'node','type':'tailscale','label':'Tailnet','tailscale_hostname':'sfo-test','tailscale_accept_routes':'1','tailscale_advertise_routes':['192.0.2.0/24'],'tailscale_ssh_server':'1','tailscale_ssh_disable_sftp':'1'}
  r=self.generate(c);self.assertEqual(r['route']['final'],'cfg-node1-out');t=r['endpoints'][0]
  self.assertEqual(t['type'],'tailscale');self.assertTrue(t['accept_routes']);self.assertTrue(t['ssh_server']['disable_sftp']);self.assertEqual(t['advertise_routes'],['192.0.2.0/24'])
 def test_library_group_dependency_closure(self):
  c=copy.deepcopy(BASE);c['profile_custom']['template']='custom';p=json.loads(c['profile_custom']['native']);p['route']['final']='cfg-group1-out';c['profile_custom']['native']=json.dumps(p)
  c['group1']={'.type':'node','type':'selector','group_nodes':['auto1','node1'],'group_default':'auto1'}
  c['auto1']={'.type':'node','type':'urltest','group_nodes':['node1'],'group_interval':'300'}
  r=self.generate(c);out={o['tag']:o for o in r['outbounds']}
  self.assertEqual(out['cfg-group1-out']['outbounds'],['cfg-auto1-out','cfg-node1-out']);self.assertIn('cfg-node1-out',out)
 def test_node_detour_loads_dependencies_in_both_modes(self):
  for mode in ['custom','global']:
   with self.subTest(mode=mode):
    c=copy.deepcopy(BASE);c['profile_custom'].update(template=mode,main_node='node1')
    c['upstream']={'.type':'node','type':'socks','address':'192.0.2.2','port':'1080','socks_version':'5'}
    c['node1']['node_detour']='upstream'
    r=self.generate(c);out={o['tag']:o for o in r['outbounds']};v=out['cfg-node1-out' if mode=='custom' else 'main-out']
    self.assertEqual(v['type'],'socks');self.assertEqual(v['server'],'192.0.2.1');self.assertEqual(v['detour'],'cfg-upstream-out')
    self.assertIn('cfg-upstream-out',out)
 def test_dependency_plan_retains_required_aliases_and_omits_unused_nodes(self):
  c=copy.deepcopy(BASE);c['profile_custom'].update(template='custom',main_node='node1')
  p=json.loads(c['profile_custom']['native']);p['route']['final']='main-out';p['route']['rules']=[{'domain':['example.invalid'],'action':'route','outbound':'cfg-group1-out'}];c['profile_custom']['native']=json.dumps(p)
  c['group1']={'.type':'node','type':'selector','group_nodes':['node1']}
  c['unused']={'.type':'node','type':'socks','address':'192.0.2.99','port':'1080'}
  result=self.generate(c);tags=[o['tag'] for o in result['outbounds']]
  self.assertEqual(len(tags),len(set(tags)));self.assertEqual(set(tags),{'direct-out','main-out','cfg-node1-out','cfg-group1-out'})
  self.assertLess(tags.index('cfg-node1-out'),tags.index('cfg-group1-out'))
if __name__=='__main__':unittest.main()
