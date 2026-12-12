"""Exercise real SRS validation, atomic publication and failed activation recovery."""
import json, os, pathlib, subprocess, tempfile, unittest, importlib.util, shutil
from test_generator import ROOT, UCODE, CORE

@unittest.skipUnless(UCODE and CORE,'UCODE and SING_BOX required')
class ResourceTests(unittest.TestCase):
 def test_seed_manifest_rejects_corruption_missing_files_and_legacy_lists(self):
  spec=importlib.util.spec_from_file_location('rule_seeds',ROOT/'scripts/rule-seeds.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
  module.verify()
  for change in ['corrupt','missing','legacy']:
   with self.subTest(change=change),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp)/'resources';shutil.copytree(ROOT/'root/etc/homeproxy/resources',p)
    if change=='corrupt':(p/'geosite-gfw.srs').write_bytes(b'bad data')
    elif change=='missing':(p/'geosite-geolocation-cn.srs').unlink()
    else:(p/'gfw_list.txt').write_text('old domain list')
    with self.assertRaises((ValueError,FileNotFoundError)):module.verify(p)

 def test_refresh_validates_all_snapshots_before_publication(self):
  spec=importlib.util.spec_from_file_location('rule_seeds',ROOT/'scripts/rule-seeds.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
  for corrupt in [False,True]:
   with self.subTest(corrupt=corrupt),tempfile.TemporaryDirectory() as tmp:
    target=pathlib.Path(tmp)/'resources';shutil.copytree(ROOT/'root/etc/homeproxy/resources',target)
    module.RESOURCES=target;module.MANIFEST=target/'seeds.json'
    before={p.name:p.read_bytes() for p in target.iterdir()};commits=[]
    def fetch(url):
     if 'api.github.com' in url:commits.append(url);return json.dumps({'sha':'a'*40}).encode()
     name=url.rsplit('/',1)[-1]
     return (ROOT/'root/etc/homeproxy/resources'/('cn.srs' if corrupt and name.startswith('geosite') else name)).read_bytes()
    module.fetch=fetch
    if corrupt:
     with self.assertRaisesRegex(ValueError,'Domain snapshots'):module.update(CORE)
     self.assertEqual(before,{p.name:p.read_bytes() for p in target.iterdir()})
    else:
     module.update(CORE);self.assertTrue(all(r['commit']=='a'*40 for r in module.verify(target)['resources']));self.assertEqual(len(commits),2)
 def test_bundled_seed_is_a_pure_dual_stack_srs(self):
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp)
   subprocess.run([CORE,'rule-set','decompile','--output',str(p/'source.json'),str(ROOT/'root/etc/homeproxy/resources/cn.srs')],check=True,capture_output=True)
   r=subprocess.run([UCODE,str(ROOT/'root/etc/homeproxy/scripts/ip_resource.uc'),str(p/'source.json'),str(p/'addresses.json')],capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr)
   data=json.loads((p/'addresses.json').read_text());self.assertTrue(data['ipv4']);self.assertTrue(data['ipv6'])
 def test_only_valid_complete_generations_replace_current(self):
  from support.transactions import TransactionFixture
  with TransactionFixture() as f:
   resource=f.path/'data/resources/cn-ip';old=(resource/'current').readlink()
   def fetch(rules,failure=''):
    (f.path/'input.json').write_text(json.dumps({'version':3,'rules':rules}))
    subprocess.run([CORE,'rule-set','compile','--output',str(f.path/'input.srs'),str(f.path/'input.json')],check=True,capture_output=True)
    return f.subscription(HP_SKIP_SUBSCRIPTIONS='1',HP_UPDATE_RESOURCES='1',HP_FORCE_RESOURCE='1',FAILURE=failure)
   r=fetch([{'ip_cidr':['1.0.1.0/24','2400:3200::/32']}]);self.assertEqual(r.returncode,0,r.stdout+r.stderr)
   new=(resource/'current').readlink();generation=resource/new
   self.assertNotEqual(old,new);self.assertEqual(generation.stat().st_mode&0o777,0o755);self.assertEqual((generation/'rules.srs').stat().st_mode&0o777,0o644)
   self.assertEqual(json.loads((generation/'addresses.json').read_text()),{'ipv4':['1.0.1.0/24'],'ipv6':['2400:3200::/32']})
   self.assertEqual(fetch([{'ip_cidr':['1.0.1.0/24','2400:3200::/32']}]).returncode,0)
   for rules,failure in [([{'ip_cidr':['2.0.0.0/8']}],'fetch'),([{'ip_cidr':['2.0.0.0/8'],'domain':['example.test']}],'')]:
    self.assertNotEqual(fetch(rules,failure).returncode,0);self.assertEqual((resource/'current').readlink(),new)
   self.assertTrue((resource/old).is_dir());self.assertFalse(list(resource.glob('.publish.*')))

class ResourceActivationTests(unittest.TestCase):
 def test_failed_activation_restores_generation_before_service(self):
  from support.transactions import TransactionFixture
  for failure in ['validation','activation','exit','firewall']:
   with self.subTest(failure=failure),TransactionFixture() as f:
    cfg=f.config();cfg['control']['bypass_cn_traffic']='1';f.write(cfg)
    resource=f.path/'data/resources/cn-ip';old=(resource/'current').readlink();before=f.config()
    (f.path/'input.json').write_text(json.dumps({'version':3,'rules':[{'ip_cidr':['3.0.0.0/8']}]}))
    subprocess.run([CORE,'rule-set','compile','--output',str(f.path/'input.srs'),str(f.path/'input.json')],check=True,capture_output=True)
    r=f.subscription(HP_UPDATE_RESOURCES='1',HP_FORCE_RESOURCE='1',FAILURE=failure)
    self.assertNotEqual(r.returncode,0,r.stdout+r.stderr);self.assertEqual((resource/'current').readlink(),old);self.assertEqual(f.config(),before)
    self.assertNotIn('stop',f.actions());self.assertNotIn('restart',f.actions())
