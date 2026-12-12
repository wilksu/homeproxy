"""GID bootstrap collisions, direct-fetch argv, and both firewall output bypasses."""
import json,os,pathlib,re,subprocess,sys,tempfile,unittest
from test_generator import ROOT

class FetchBypassTests(unittest.TestCase):
 def test_group_bootstrap_is_idempotent_and_rejects_gid_or_name_collisions(self):
  source=(ROOT/'root/etc/uci-defaults/luci-homeproxy-fetch-group').read_text()
  for group,success in [('root:x:0:\n',True),('homeproxy-fetch:x:5567:\n',True),('other:x:5567:\n',False),('homeproxy-fetch:x:5568:\n',False)]:
   with self.subTest(group=group),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp);(p/'group').write_text(group);(p/'gid').write_text('5567\n');(p/'functions').write_text('group_add() { printf "%s:x:%s:\\n" "$1" "$2" >> "$FIXTURE/group"; }\n')
    script=p/'initialize';script.write_text(source.replace('/lib/functions.sh',str(p/'functions')).replace('/etc/group',str(p/'group')).replace('/usr/share/homeproxy/fetch-gid',str(p/'gid')))
    env={**os.environ,'FIXTURE':tmp};r=subprocess.run(['sh',str(script)],env=env,capture_output=True,text=True);self.assertEqual(r.returncode==0,success,r.stderr)
    if success:
     self.assertEqual(subprocess.run(['sh',str(script)],env=env,capture_output=True).returncode,0);self.assertEqual((p/'group').read_text().count('homeproxy-fetch:'),1)
    else:self.assertEqual((p/'group').read_text(),group)
 def test_direct_launcher_checks_group_and_preserves_literal_curl_arguments(self):
  source=(ROOT/'root/etc/homeproxy/scripts/direct_fetch.sh').read_text()
  for gid in ['5567','5568','']:
   with self.subTest(gid=gid),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp);(p/'gid').write_text('5567\n');(p/'group').write_text('homeproxy-fetch:x:'+gid+':\n' if gid else '')
    (p/'capsh').write_text('#!'+sys.executable+'\nimport json,sys\nprint(json.dumps(sys.argv[1:]))\n');(p/'capsh').chmod(0o755)
    script=p/'direct';script.write_text(source.replace('/etc/group',str(p/'group')).replace('/usr/share/homeproxy/fetch-gid',str(p/'gid')))
    literal='http://fixture.test/?x=$(echo literal)&quote="value"';r=subprocess.run(['sh',str(script),'curl',literal],capture_output=True,text=True,env={**os.environ,'PATH':tmp+':'+os.environ['PATH']})
    self.assertEqual(r.returncode==0,gid=='5567',r.stderr)
    if gid=='5567':self.assertEqual(json.loads(r.stdout),['--gid=5567','--shell=/bin/sh','--','-c','exec "$@"','homeproxy-fetch','curl',literal])
 def test_gid_return_precedes_interception_in_both_output_chains(self):
  source=(ROOT/'root/etc/homeproxy/scripts/firewall_post.ut').read_text()
  def check(text):
   redir=text.split('chain homeproxy_output_redir {',1)[1].split('chain mangle_prerouting',1)[0]
   output=text.split('chain mangle_output {',1)[1]
   for block,operation in [(redir,'jump homeproxy_tcp'),(output,'meta mark')]:
    self.assertIn('meta skgid {{ fetch_gid }} return',block);self.assertLess(block.index('meta skgid'),block.index(operation))
  check(source)
  first=source.index(' meta skgid {{ fetch_gid }} return');second=source.index(' meta skgid {{ fetch_gid }} return',first+1)
  for start in [first,second]:
   with self.assertRaises(AssertionError):check(source[:start]+source[start:].replace(' meta skgid {{ fetch_gid }} return','',1))
  self.assertIn('+flock',(ROOT/'Makefile').read_text());self.assertIn('+libcap-bin',(ROOT/'Makefile').read_text())
