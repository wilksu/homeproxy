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
   self.assertIn('filtering removed a referenced node',(f.path/'run/sfo.log').read_text())

 def test_direct_domain_fetch_resolves_via_gid_dig_and_fails_closed(self):
  import hashlib
  with TransactionFixture() as f:
   url='https://sub.example.test/feed';gh=hashlib.md5(url.encode()).hexdigest()
   cfg=f.config();cfg['subscription'].update(update_via_proxy='0',subscription_url=[url]);f.write(cfg)
   (f.path/'feed2').write_text('socks://192.0.2.9:1080#cdn')
   (f.path/'dig-calls').unlink(missing_ok=True);(f.path/'curl-calls').unlink(missing_ok=True);(f.path/'direct-fetch-calls').unlink(missing_ok=True)
   result=f.subscription(SFO_TEST_DIG_IP='203.0.113.10',REDIRECT_URL='https://cdn.example.test/feed2')
   self.assertEqual(result.returncode,0,result.stdout+result.stderr)
   dig_log=(f.path/'dig-calls').read_text()
   curl_log=(f.path/'curl-calls').read_text()
   df_log=(f.path/'direct-fetch-calls').read_text()
   self.assertIn('sub.example.test A',dig_log);self.assertIn('cdn.example.test A',dig_log)
   self.assertIn('--resolve sub.example.test:443:203.0.113.10',curl_log)
   self.assertIn('--resolve cdn.example.test:443:203.0.113.10',curl_log)
   self.assertIn('/dig ',df_log);self.assertIn('/curl ',df_log)
   # Failing direct DNS lookup or returning FakeIP must fail closed without calling curl.
   (f.path/'curl-calls').unlink(missing_ok=True)
   for extra in [{'FAILURE':'dns'},{'SFO_TEST_DIG_IP':'198.18.0.5'}]:
    self.assertNotEqual(f.subscription(**extra).returncode,0)
    self.assertFalse((f.path/'curl-calls').exists())

 def test_direct_query_only_and_relative_redirects(self):
  with TransactionFixture() as f:
   for initial_url,location,final_url in [
    ('https://sub.example.test/folder/feed','?token=fixture','https://sub.example.test/folder/feed?token=fixture'),
    ('https://sub.example.test/folder/feed','feed2?v=2','https://sub.example.test/folder/feed2?v=2'),
    ('https://sub.example.test/folder/feed','https://cdn.example.test/next','https://cdn.example.test/next'),
   ]:
    with self.subTest(location=location):
     cfg=f.config();cfg['subscription'].update(update_via_proxy='0',subscription_url=[initial_url]);f.write(cfg)
     (f.path/'feed').write_text('socks://192.0.2.9:1080#ok')
     (f.path/'feed2').write_text('socks://192.0.2.9:1080#ok2')
     (f.path/'dig-calls').unlink(missing_ok=True);(f.path/'curl-calls').unlink(missing_ok=True)
     r=f.subscription(SFO_TEST_DIG_IP='203.0.113.10',REDIRECT_URL=location,REDIRECT_FINAL_URL=final_url)
     self.assertEqual(r.returncode,0,r.stdout+r.stderr)
     curl_lines=(f.path/'curl-calls').read_text().splitlines()
     self.assertTrue(any(line.endswith(' '+final_url) for line in curl_lines),curl_lines)
     self.assertEqual(len((f.path/'dig-calls').read_text().splitlines()),4)

 def test_direct_local_hosts_and_dhcp_domains_resolve_without_external_dns(self):
  with TransactionFixture() as f:
   hosts=f.path/'hosts';hosts.write_text('203.0.113.20 nas.internal\n')
   dhcp_dir=f.path/'dhcp-uci';dhcp_dir.mkdir()
   (dhcp_dir/'dhcp').write_text(json.dumps({
    '@dnsmasq[0]':{'.type':'dnsmasq','domain':'lan','address':['/sub.lan/203.0.113.21']},
    'h1':{'.type':'domain','name':'router-feed','ip':'203.0.113.22'},
    'c1':{'.type':'cname','cname':'alias.lan','target':'router-feed.lan'},
    'c2':{'.type':'cname','cname':'c1.lan','target':'c2.lan'},
    'c3':{'.type':'cname','cname':'c2','target':'nas.internal'},
    'c4':{'.type':'cname','cname':'short','target':'router-feed'},
    'cloop1':{'.type':'cname','cname':'loop1.lan','target':'loop2.lan'},
    'cloop2':{'.type':'cname','cname':'loop2.lan','target':'loop1.lan'},
    'cext':{'.type':'cname','cname':'ext-alias.lan','target':'sub.example.test'}
   }))
   dnsmasq_conf=f.path/'dnsmasq.conf';dnsmasq_conf.write_text('cname=conf-alias.lan,router-feed.lan,300\n')
   # Even when external DNS fails and active policy configures FakeIP, local hostnames still resolve directly.
   cfg=f.config()
   cfg['profile_custom']['native']=json.dumps({
    'dns':{
     'servers':[
      {'type':'udp','tag':'default-dns','server':'223.5.5.5','detour':'direct-out'},
      {'type':'fakeip','tag':'fakeip','inet4_range':'198.18.0.0/15'}
     ],
     'rules':[{'query_type':['A'],'server':'fakeip'}],
     'final':'default-dns'
    },
    'route':{'rules':[],'rule_set':[],'final':'direct-out','default_domain_resolver':'default-dns'}
   })
   for url,expected_resolve in [
    ('https://nas.internal/sub','nas.internal:443:203.0.113.20'),
    ('https://api.sub.lan/sub','api.sub.lan:443:203.0.113.21'),
    ('https://router-feed.lan/sub','router-feed.lan:443:203.0.113.22'),
    ('https://alias.lan/sub','alias.lan:443:203.0.113.22'),
    ('https://c1.lan/sub','c1.lan:443:203.0.113.20'),
    ('https://short.lan/sub','short.lan:443:203.0.113.22'),
    ('https://conf-alias.lan/sub','conf-alias.lan:443:203.0.113.22'),
   ]:
    with self.subTest(url=url):
     cfg['subscription'].update(update_via_proxy='0',subscription_url=[url]);f.write(cfg)
     (f.path/'feed').write_text('socks://192.0.2.9:1080#local')
     (f.path/'dig-calls').unlink(missing_ok=True);(f.path/'curl-calls').unlink(missing_ok=True)
     r=f.subscription(FAILURE='dns',SFO_DIRECT_HOSTS=str(hosts),SFO_DHCP_CONF_DIR=str(dhcp_dir),SFO_DIRECT_LEASES='/nonexistent',SFO_DIRECT_DNSMASQ_CONF=str(dnsmasq_conf))
     self.assertEqual(r.returncode,0,r.stdout+r.stderr)
     self.assertFalse((f.path/'dig-calls').exists())
     self.assertIn('--resolve '+expected_resolve,(f.path/'curl-calls').read_text())

   # CNAME cycle must terminate cleanly and fail closed without calling dig or curl.
   cfg['subscription'].update(update_via_proxy='0',subscription_url=['https://loop1.lan/sub']);f.write(cfg)
   (f.path/'dig-calls').unlink(missing_ok=True);(f.path/'curl-calls').unlink(missing_ok=True)
   r_loop=f.subscription(SFO_TEST_DIG_IP='203.0.113.10',SFO_DIRECT_HOSTS=str(hosts),SFO_DHCP_CONF_DIR=str(dhcp_dir),SFO_DIRECT_LEASES='/nonexistent',SFO_DIRECT_DNSMASQ_CONF=str(dnsmasq_conf))
   self.assertNotEqual(r_loop.returncode,0)
   self.assertFalse((f.path/'dig-calls').exists())
   self.assertFalse((f.path/'curl-calls').exists())

   # Local CNAME pointing to an external host queries upstream dig for canonical target while preserving SNI Host in curl --resolve.
   cfg['subscription'].update(update_via_proxy='0',subscription_url=['https://ext-alias.lan/sub']);f.write(cfg)
   (f.path/'dig-calls').unlink(missing_ok=True);(f.path/'curl-calls').unlink(missing_ok=True)
   r_ext=f.subscription(SFO_TEST_DIG_IP='203.0.113.30',SFO_DIRECT_HOSTS=str(hosts),SFO_DHCP_CONF_DIR=str(dhcp_dir),SFO_DIRECT_LEASES='/nonexistent',SFO_DIRECT_DNSMASQ_CONF=str(dnsmasq_conf))
   self.assertEqual(r_ext.returncode,0,r_ext.stdout+r_ext.stderr)
   self.assertIn('sub.example.test A',(f.path/'dig-calls').read_text())
   self.assertIn('--resolve ext-alias.lan:443:203.0.113.30',(f.path/'curl-calls').read_text())

 def test_referenced_subscription_rejection_does_not_block_other_healthy_source(self):
  import hashlib
  with TransactionFixture() as f:
   url2='http://healthy.test/feed2';gh2=hashlib.md5(url2.encode()).hexdigest()
   cfg=f.config();cfg['subscription']['subscription_url']=['http://fixture.test/feed',url2]
   cfg['profile_custom']['main_node']=OLD
   cfg['n_other']={'.type':'node','type':'socks','address':'192.0.2.10','port':'1080','label':'old2','grouphash':gh2,'node_id':'n_other','socks_version':'5'}
   f.write(cfg);(f.path/'feed2').write_text('socks://192.0.2.11:1080#healthy-new')
   result=f.subscription();self.assertEqual(result.returncode,0,result.stdout+result.stderr)
   after=f.config()
   self.assertIn(OLD,after)
   self.assertNotIn('n_other',after)
   self.assertTrue(any(v.get('label')=='healthy-new' and v.get('grouphash')==gh2 for v in after.values()))
   self.assertIn('rejected:',(f.path/'run/sfo.log').read_text())
