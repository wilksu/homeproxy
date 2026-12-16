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
    p=pathlib.Path(tmp)/'resources';shutil.copytree(ROOT/'root/etc/sfo/resources',p)
    if change=='corrupt':(p/'geosite-gfw.srs').write_bytes(b'bad data')
    elif change=='missing':(p/'geosite-geolocation-cn.srs').unlink()
    else:(p/'gfw_list.txt').write_text('old domain list')
    with self.assertRaises((ValueError,FileNotFoundError)):module.verify(p)

 def test_refresh_validates_all_snapshots_before_publication(self):
  spec=importlib.util.spec_from_file_location('rule_seeds',ROOT/'scripts/rule-seeds.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
  for corrupt in [False,True]:
   with self.subTest(corrupt=corrupt),tempfile.TemporaryDirectory() as tmp:
    target=pathlib.Path(tmp)/'resources';shutil.copytree(ROOT/'root/etc/sfo/resources',target)
    module.RESOURCES=target;module.MANIFEST=target/'seeds.json'
    before={p.name:p.read_bytes() for p in target.iterdir()};commits=[]
    def fetch(url):
     if 'api.github.com' in url:commits.append(url);return json.dumps({'sha':'a'*40}).encode()
     name=url.rsplit('/',1)[-1]
     return (ROOT/'root/etc/sfo/resources'/('cn.srs' if corrupt and name.startswith('geosite') else name)).read_bytes()
    module.fetch=fetch
    if corrupt:
     with self.assertRaisesRegex(ValueError,'Domain snapshots'):module.update(CORE)
     self.assertEqual(before,{p.name:p.read_bytes() for p in target.iterdir()})
    else:
     module.update(CORE);self.assertTrue(all(r['commit']=='a'*40 for r in module.verify(target)['resources']));self.assertEqual(len(commits),2)
 def test_bundled_seed_is_a_pure_dual_stack_srs(self):
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp)
   subprocess.run([CORE,'rule-set','decompile','--output',str(p/'source.json'),str(ROOT/'root/etc/sfo/resources/cn.srs')],check=True,capture_output=True)
   r=subprocess.run([UCODE,str(ROOT/'root/etc/sfo/scripts/ip_resource.uc'),str(p/'source.json'),str(p/'addresses.json')],capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr)
   data=json.loads((p/'addresses.json').read_text());self.assertTrue(data['ipv4']);self.assertTrue(data['ipv6'])
 def test_only_valid_complete_generations_replace_current(self):
  from support.transactions import TransactionFixture
  with TransactionFixture() as f:
   resource=f.path/'data/resources/cn-ip';old=(resource/'current').readlink()
   def fetch(rules,failure=''):
    (f.path/'input.json').write_text(json.dumps({'version':3,'rules':rules}))
    subprocess.run([CORE,'rule-set','compile','--output',str(f.path/'input.srs'),str(f.path/'input.json')],check=True,capture_output=True)
    return f.subscription(SFO_SKIP_SUBSCRIPTIONS='1',SFO_UPDATE_RESOURCES='1',SFO_FORCE_RESOURCE='1',FAILURE=failure)
   r=fetch([{'ip_cidr':['1.0.1.0/24','2400:3200::/32']}]);self.assertEqual(r.returncode,0,r.stdout+r.stderr)
   new=(resource/'current').readlink();generation=resource/new
   self.assertNotEqual(old,new);self.assertEqual(generation.stat().st_mode&0o777,0o755);self.assertEqual((generation/'rules.srs').stat().st_mode&0o777,0o644)
   self.assertEqual(json.loads((generation/'addresses.json').read_text()),{'ipv4':['1.0.1.0/24'],'ipv6':['2400:3200::/32']})
   self.assertEqual(fetch([{'ip_cidr':['1.0.1.0/24','2400:3200::/32']}]).returncode,0)
   for rules,failure in [([{'ip_cidr':['2.0.0.0/8']}],'fetch'),([{'ip_cidr':['2.0.0.0/8'],'domain':['example.test']}],'')]:
    self.assertNotEqual(fetch(rules,failure).returncode,0);self.assertEqual((resource/'current').readlink(),new)
   self.assertTrue((resource/old).is_dir());self.assertFalse(list(resource.glob('.publish.*')))
   for third in ['1.0.2.0/24','1.0.3.0/24']:
    prev=(resource/'current').readlink()
    self.assertEqual(fetch([{'ip_cidr':[third]}]).returncode,0)
   gens=[x.name for x in resource.iterdir() if x.is_dir() and x.name not in ['current','next','rollback']]
   self.assertEqual(set(gens),{str((resource/'current').readlink()),str(prev)})

 def test_fresh_cn_ip_publication_sets_traversable_permissions_under_umask(self):
  from support.transactions import TransactionFixture
  with TransactionFixture() as f:
   data=f.path/'data/resources'
   # Run update_resources.sh directly with cn-ip and parent resources missing under umask 077.
   shutil.rmtree(data)
   data.mkdir(mode=0o700);(data/'cn.srs').write_bytes((ROOT/'root/etc/sfo/resources/cn.srs').read_bytes())
   res=subprocess.run(['sh',str(f.scripts/'update_resources.sh'),'cn_ip','--seed'],env=f.env,capture_output=True,text=True)
   self.assertEqual(res.returncode,0,res.stdout+res.stderr)
   self.assertEqual(data.stat().st_mode&0o777,0o755)
   self.assertEqual((data/'cn-ip').stat().st_mode&0o777,0o755)
   cur=data/'cn-ip'/((data/'cn-ip/current').readlink())
   self.assertEqual(cur.stat().st_mode&0o777,0o755)
   self.assertEqual((cur/'rules.srs').stat().st_mode&0o777,0o644)

 def test_upgrade_ensure_resources_repairs_legacy_0700_permissions(self):
  from support.transactions import TransactionFixture
  with TransactionFixture() as f:
   data=f.path/'data/resources'
   cn_ip=data/'cn-ip'
   gen=cn_ip/(cn_ip/'current').readlink()
   for path in [gen/'rules.srs',gen/'addresses.json',gen/'version']:
    path.chmod(0o600)
   for d in [gen,cn_ip,data]:
    d.chmod(0o700)
   res=subprocess.run(['sh',str(f.scripts/'ensure_resources.sh')],env=f.env,capture_output=True,text=True)
   self.assertEqual(res.returncode,0,res.stdout+res.stderr)
   self.assertEqual(data.stat().st_mode&0o777,0o755)
   self.assertEqual(cn_ip.stat().st_mode&0o777,0o755)
   self.assertEqual(gen.stat().st_mode&0o777,0o755)
   for path in [gen/'rules.srs',gen/'addresses.json',gen/'version']:
    self.assertEqual(path.stat().st_mode&0o777,0o644)

 def test_scoped_pruning_preserves_user_files_across_generation_rotations(self):
  from support.transactions import TransactionFixture
  with TransactionFixture() as f:
   resource=f.path/'data/resources/cn-ip'
   user_file=resource/'custom-policy.srs';user_file.write_bytes(b'custom-srs-data')
   user_dir=resource/'user-notes';user_dir.mkdir();(user_dir/'readme.txt').write_text('keep me')
   def fetch(rules,failure=''):
    (f.path/'input.json').write_text(json.dumps({'version':3,'rules':rules}))
    subprocess.run([CORE,'rule-set','compile','--output',str(f.path/'input.srs'),str(f.path/'input.json')],check=True,capture_output=True)
    return f.subscription(SFO_SKIP_SUBSCRIPTIONS='1',SFO_UPDATE_RESOURCES='1',SFO_FORCE_RESOURCE='1',FAILURE=failure)
   for cidr in ['1.0.1.0/24','1.0.2.0/24','1.0.3.0/24']:
    prev=(resource/'current').readlink()
    self.assertEqual(fetch([{'ip_cidr':[cidr]}]).returncode,0)
   self.assertTrue(user_file.is_file() and user_file.read_bytes()==b'custom-srs-data')
   self.assertTrue((user_dir/'readme.txt').is_file() and (user_dir/'readme.txt').read_text()=='keep me')
   gens=[x.name for x in resource.iterdir() if x.is_dir() and x.name not in ['current','next','rollback','user-notes']]
   self.assertEqual(set(gens),{str((resource/'current').readlink()),str(prev)})
   # Activation failure rolls back to previous generation while preserving user artifacts.
   before_fail=(resource/'current').readlink()
   self.assertNotEqual(fetch([{'ip_cidr':['1.0.4.0/24']}],failure='activation').returncode,0)
   self.assertEqual((resource/'current').readlink(),before_fail)
   self.assertTrue(user_file.is_file())
   self.assertTrue((user_dir/'readme.txt').is_file())

class ResourceActivationTests(unittest.TestCase):
 def test_failed_activation_restores_generation_before_service(self):
  from support.transactions import TransactionFixture
  for failure in ['validation','activation','exit','firewall']:
   with self.subTest(failure=failure),TransactionFixture() as f:
    cfg=f.config();cfg['control']['bypass_cn_traffic']='1';f.write(cfg)
    resource=f.path/'data/resources/cn-ip';old=(resource/'current').readlink();before=f.config()
    (f.path/'input.json').write_text(json.dumps({'version':3,'rules':[{'ip_cidr':['3.0.0.0/8']}]}))
    subprocess.run([CORE,'rule-set','compile','--output',str(f.path/'input.srs'),str(f.path/'input.json')],check=True,capture_output=True)
    r=f.subscription(SFO_UPDATE_RESOURCES='1',SFO_FORCE_RESOURCE='1',FAILURE=failure)
    self.assertNotEqual(r.returncode,0,r.stdout+r.stderr);self.assertEqual((resource/'current').readlink(),old);self.assertEqual(f.config(),before)
    self.assertNotIn('stop',f.actions());self.assertNotIn('restart',f.actions())
