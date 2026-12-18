"""Exercise bundled SRS manifest validation, pure dual-stack CN snapshot, and prepare permission repair."""
import importlib.util, ipaddress, json, os, pathlib, shutil, subprocess, tempfile, unittest
from test_generator import ROOT, CORE

@unittest.skipUnless(CORE, 'SING_BOX required')
class ResourceTests(unittest.TestCase):
 def test_seed_manifest_rejects_corruption_missing_files_and_legacy_lists(self):
  spec = importlib.util.spec_from_file_location('rule_seeds', ROOT / 'scripts/rule-seeds.py')
  module = importlib.util.module_from_spec(spec)
  spec.loader.exec_module(module)
  module.verify()
  for change in ['corrupt', 'missing', 'legacy']:
   with self.subTest(change=change), tempfile.TemporaryDirectory() as tmp:
    p = pathlib.Path(tmp) / 'resources'
    shutil.copytree(ROOT / 'root/etc/sfo/resources', p)
    if change == 'corrupt':
     (p / 'geosite-gfw.srs').write_bytes(b'bad data')
    elif change == 'missing':
     (p / 'geosite-geolocation-cn.srs').unlink()
    else:
     (p / 'gfw_list.txt').write_text('old domain list')
    with self.assertRaises((ValueError, FileNotFoundError)):
     module.verify(p)

 def test_refresh_validates_all_snapshots_before_publication(self):
  spec = importlib.util.spec_from_file_location('rule_seeds', ROOT / 'scripts/rule-seeds.py')
  module = importlib.util.module_from_spec(spec)
  spec.loader.exec_module(module)
  for corrupt in [False, True]:
   with self.subTest(corrupt=corrupt), tempfile.TemporaryDirectory() as tmp:
    target = pathlib.Path(tmp) / 'resources'
    shutil.copytree(ROOT / 'root/etc/sfo/resources', target)
    module.RESOURCES = target
    module.MANIFEST = target / 'seeds.json'
    before = {p.name: p.read_bytes() for p in target.iterdir()}
    commits = []
    def fetch(url):
     if 'api.github.com' in url:
      commits.append(url)
      return json.dumps({'sha': 'a' * 40}).encode()
     name = url.rsplit('/', 1)[-1]
     return (ROOT / 'root/etc/sfo/resources' / ('cn.srs' if corrupt and name.startswith('geosite') else name)).read_bytes()
    module.fetch = fetch
    if corrupt:
     with self.assertRaisesRegex(ValueError, 'Domain snapshots'):
      module.update(CORE)
     self.assertEqual(before, {p.name: p.read_bytes() for p in target.iterdir()})
    else:
     module.update(CORE)
     self.assertTrue(all(r['commit'] == 'a' * 40 for r in module.verify(target)['resources']))
     self.assertEqual(len(commits), 2)

 def test_bundled_seed_is_a_pure_dual_stack_srs(self):
  with tempfile.TemporaryDirectory() as tmp:
   p = pathlib.Path(tmp)
   subprocess.run([CORE, 'rule-set', 'decompile', '--output', str(p / 'source.json'),
                   str(ROOT / 'root/etc/sfo/resources/cn.srs')], check=True, capture_output=True)
   rules = json.loads((p / 'source.json').read_text())['rules']
   self.assertTrue(rules)
   self.assertFalse(any(set(rule) != {'ip_cidr'} for rule in rules))
   families = {ipaddress.ip_network(cidr, strict=False).version for rule in rules
               for cidr in ([rule['ip_cidr']] if isinstance(rule['ip_cidr'], str) else rule['ip_cidr'])}
   self.assertEqual(families, {4, 6})

 def test_prepare_repairs_legacy_0700_resources_directory_permissions(self):
  with tempfile.TemporaryDirectory() as tmp:
   p = pathlib.Path(tmp)
   etc_dir = p / 'etc/sfo'
   run_dir = p / 'run/sfo'
   res_dir = etc_dir / 'resources'
   res_dir.mkdir(parents=True, mode=0o700)
   res_dir.chmod(0o700)
   (etc_dir / 'api.secret').write_text('0' * 64)
   source = (ROOT / 'root/etc/sfo/scripts/prepare.sh').read_text()
   source = source.replace('/etc/sfo', str(etc_dir)).replace('/var/run/sfo', str(run_dir))
   script = 'chown() { :; }\nuci() { return 1; }\n' + source
   res = subprocess.run(['sh', '-c', script], capture_output=True, text=True)
   self.assertEqual(res.returncode, 0, res.stderr)
   self.assertEqual(res_dir.stat().st_mode & 0o777, 0o755)
