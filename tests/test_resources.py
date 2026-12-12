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
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp);(p/'bin').mkdir();resource=p/'resources/cn-ip'
   source=(ROOT/'root/etc/homeproxy/scripts/update_resources.sh').read_text().replace('/etc/homeproxy/resources',str(p/'resources')).replace('/var/run/homeproxy',str(p/'run')).replace('/etc/homeproxy/scripts/ip_resource.uc',str(ROOT/'root/etc/homeproxy/scripts/ip_resource.uc')).replace(str(p/'resources/cn.srs'),str(p/'input.srs'))
   script=p/'update';script.write_text(source)
   for name,body in [('sing-box','#!/bin/sh\nexec "'+CORE+'" "$@"\n'),('ucode','#!/bin/sh\nexec "'+UCODE+'" "$@"\n'),('curl','#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\ncp "$INPUT" "$2"\nexit "${FETCH_STATUS:-0}"\n')]:
    (p/'bin'/name).write_text(body);(p/'bin'/name).chmod(0o755)
   env={**os.environ,'PATH':str(p/'bin')+':'+os.environ['PATH'],'INPUT':str(p/'input.srs')}
   def fetch(rules,status=0,seed=False):
    (p/'input.json').write_text(json.dumps({'version':3,'rules':rules}))
    subprocess.run([CORE,'rule-set','compile','--output',str(p/'input.srs'),str(p/'input.json')],check=True,capture_output=True)
    return subprocess.run(['sh',str(script),'cn_ip',*(['--seed'] if seed else [])],env={**env,'FETCH_STATUS':str(status)},capture_output=True,text=True)
   good=[{'ip_cidr':['1.0.1.0/24','2400:3200::/32']}]
   r=fetch(good,status=22,seed=True);self.assertEqual(r.returncode,0,r.stderr)
   old=(resource/'current').readlink();generation=resource/old
   self.assertEqual(json.loads((generation/'addresses.json').read_text()),{'ipv4':['1.0.1.0/24'],'ipv6':['2400:3200::/32']})
   self.assertEqual(generation.stat().st_mode&0o777,0o755)
   self.assertEqual((generation/'rules.srs').stat().st_mode&0o777,0o644)
   self.assertEqual(fetch(good).returncode,3)
   self.assertNotEqual(fetch([{'ip_cidr':['2.0.0.0/8']}],22).returncode,0)
   self.assertNotEqual(fetch([{'ip_cidr':['2.0.0.0/8'],'domain':['example.test']}]).returncode,0)
   self.assertEqual((resource/'current').readlink(),old)
   self.assertTrue(generation.is_dir());self.assertFalse(list(resource.glob('.download.*')))
   r=fetch([{'ip_cidr':['3.0.0.0/8']}]);self.assertEqual(r.returncode,0,r.stderr)
   self.assertNotEqual((resource/'current').readlink(),old);self.assertTrue(generation.is_dir())
   self.assertFalse((p/'run/update-cn-ip.lock').exists())

class ResourceActivationTests(unittest.TestCase):
 def test_failed_activation_restores_generation_before_service(self):
  for fail,status,force in [('0','0','0'),('1','0','0'),('0','22','0'),('0','22','1')]:
   with self.subTest(fail=fail,status=status,force=force),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp);(p/'bin').mkdir();(p/'config').mkdir();(p/'config/homeproxy').write_text('original')
    resource=p/'resources';resource.mkdir();(resource/'old').mkdir();(resource/'new').mkdir();(resource/'current').symlink_to('old');(resource/'old/rules.srs').write_text('existing resource')
    source=(ROOT/'root/etc/homeproxy/scripts/subscription-transaction.sh').read_text().replace('/etc/homeproxy/scripts',str(p)).replace('/etc/homeproxy/resources/cn-ip',str(resource)).replace('/etc/config',str(p/'config')).replace('/var/run/homeproxy',str(p/'run')).replace('/etc/init.d/homeproxy',str(p/'service'))
    (p/'transaction').write_text(source)
    files={
     'bin/uci':'#!/bin/sh\ncase "$*" in *export*) cat "$HP_UCI_CONF_DIR/homeproxy";; esac\n',
     'bin/ucode':'''#!/bin/sh
case "$*" in
 *rename*) mv -Tf "$RESOURCE/rollback" "$RESOURCE/current";;
 *requiresChinaIP*) echo 1;;
 *update_subscriptions.uc*) touch "$SUBS_UPDATED";;
 *) echo '1 0';;
esac
''',
     'bin/sleep':'#!/bin/sh\nexit 0\n',
     'update_resources.sh':'#!/bin/sh\n[ "$FETCH_STATUS" = 0 ] || exit "$FETCH_STATUS"\nln -s new "$RESOURCE/next"\nmv -Tf "$RESOURCE/next" "$RESOURCE/current"\n',
     'service':'''#!/bin/sh
printf '%s:%s\\n' "$1" "$(readlink "$RESOURCE/current")" >> "$ACTIONS"
[ "$1" != restart ] || [ "$FAIL" = 0 ]
'''}
    for name,body in files.items():(p/name).write_text(body);(p/name).chmod(0o755)
    env={**os.environ,'PATH':str(p/'bin')+':'+os.environ['PATH'],'RESOURCE':str(resource),'ACTIONS':str(p/'actions'),'FAIL':fail,'FETCH_STATUS':status,'HP_SKIP_SUBSCRIPTIONS':'0','HP_UPDATE_RESOURCES':'1','HP_FORCE_RESOURCE':force,'SUBS_UPDATED':str(p/'updated')}
    r=subprocess.run(['sh',str(p/'transaction')],env=env,capture_output=True,text=True)
    self.assertEqual(r.returncode!=0,fail=='1' or status!='0' and force=='1',r.stderr)
    self.assertEqual((p/'updated').exists(),status=='0' or force=='0')
    self.assertEqual((resource/'current').readlink(),pathlib.Path('old' if fail=='1' or status!='0' else 'new'))
    actions=(p/'actions').read_text().splitlines() if (p/'actions').exists() else []
    self.assertEqual(actions,[] if status!='0' else ['restart:new','stop:old','start:old'] if fail=='1' else ['restart:new'])
    self.assertFalse(list((p/'run').iterdir()))
