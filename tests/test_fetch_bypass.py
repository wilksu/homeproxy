"""GID bootstrap collisions, direct-fetch argv, and both firewall output bypasses."""
import json,os,pathlib,re,subprocess,sys,tempfile,unittest
from test_generator import ROOT

class FetchBypassTests(unittest.TestCase):
 def test_group_bootstrap_is_idempotent_and_rejects_gid_or_name_collisions(self):
  source=(ROOT/'root/etc/uci-defaults/luci-sfo-fetch-group').read_text()
  for group,success in [('root:x:0:\n',True),('homeproxy-fetch:x:5567:\n',True),('sfo-fetch:x:5568:\n',True),('other:x:5568:\n',False),('sfo-fetch:x:5569:\n',False)]:
   with self.subTest(group=group),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp);(p/'group').write_text(group);(p/'gid').write_text('5568\n');(p/'functions').write_text('group_add() { printf "%s:x:%s:\\n" "$1" "$2" >> "$FIXTURE/group"; }\n')
    script=p/'initialize';script.write_text(source.replace('/lib/functions.sh',str(p/'functions')).replace('/etc/group',str(p/'group')).replace('/usr/share/sfo/fetch-gid',str(p/'gid')))
    env={**os.environ,'FIXTURE':tmp};r=subprocess.run(['sh',str(script)],env=env,capture_output=True,text=True);self.assertEqual(r.returncode==0,success,r.stderr)
    if success:
     self.assertEqual(subprocess.run(['sh',str(script)],env=env,capture_output=True).returncode,0);self.assertEqual((p/'group').read_text().count('sfo-fetch:'),1)
    else:self.assertEqual((p/'group').read_text(),group)
 def test_direct_launcher_checks_group_and_preserves_literal_curl_arguments(self):
  source=(ROOT/'root/etc/sfo/scripts/direct_fetch.sh').read_text()
  for gid in ['5568','5569','']:
   with self.subTest(gid=gid),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp);(p/'gid').write_text('5568\n');(p/'group').write_text('sfo-fetch:x:'+gid+':\n' if gid else '')
    (p/'capsh').write_text('#!'+sys.executable+'\nimport json,sys\nprint(json.dumps(sys.argv[1:]))\n');(p/'capsh').chmod(0o755)
    script=p/'direct';script.write_text(source.replace('/etc/group',str(p/'group')).replace('/usr/share/sfo/fetch-gid',str(p/'gid')))
    literal='http://fixture.test/?x=$(echo literal)&quote="value"';r=subprocess.run(['sh',str(script),'curl',literal],capture_output=True,text=True,env={**os.environ,'PATH':tmp+':'+os.environ['PATH']})
    self.assertEqual(r.returncode==0,gid=='5568',r.stderr)
    if gid=='5568':self.assertEqual(json.loads(r.stdout),['--gid=5568','--shell=/bin/sh','--','-c','exec "$@"','sfo-fetch','curl',literal])
 def test_gid_return_precedes_interception_in_both_output_chains(self):
  source=(ROOT/'root/etc/sfo/scripts/firewall_post.ut').read_text()
  def check(text):
   redir=text.split('chain sfo_output_redir {',1)[1].split('chain mangle_prerouting',1)[0]
   output=text.split('chain mangle_output {',1)[1]
   for block,operation in [(redir,'jump sfo_tcp'),(output,'meta mark')]:
    self.assertIn('meta skgid {{ fetch_gid }} return',block);self.assertLess(block.index('meta skgid'),block.index(operation))
  check(source)
  first=source.index(' meta skgid {{ fetch_gid }} return');second=source.index(' meta skgid {{ fetch_gid }} return',first+1)
  for start in [first,second]:
   with self.assertRaises(AssertionError):check(source[:start]+source[start:].replace(' meta skgid {{ fetch_gid }} return','',1))
  self.assertIn('+flock',(ROOT/'Makefile').read_text());self.assertIn('+libcap-bin',(ROOT/'Makefile').read_text())
 def test_firewall_reads_system_dhcp_port_outside_sfo_snapshot(self):
  from test_generator import ROOT,UCODE,BASE
  if not UCODE:self.skipTest('UCODE required')
  source=(ROOT/'root/etc/sfo/scripts/firewall_post.ut').read_text().split('{%-',1)[1].split('-%}',1)[0]
  header=source.replace('/etc/sfo/scripts/policy.uc','policy').replace('/usr/share/sfo/fetch-gid',os.devnull)
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp)
   (p/'sfo_only.json').write_text(json.dumps(BASE))
   (p/'dhcp.json').write_text(json.dumps({'@dnsmasq[0]':{'.type':'dnsmasq','port':'1053'}}))
   mock_uci=(ROOT/'tests/support/uci.uc').read_text()
   # Replace header cursor helper so dhcp_uci loads dhcp.json while sfo uci loads sfo_only.json.
   code="""
import {readfile} from 'fs';
const sfoData=json(readfile(getenv('SFO_UCI_CONF_DIR')+'/sfo'));
const dhcpData=json(readfile(getenv('SFO_DHCP_CONF_DIR')+'/dhcp'));
const cursor=(dir)=>{const map=(dir===getenv('SFO_DHCP_CONF_DIR'))?dhcpData:sfoData;return {load:()=>true,get:(_c,s,k)=>map[s]?.[k]};};
const require=()=>({parse_subnet:()=>true});
const policyFor=()=>({policy:{dns:{servers:[]}}});
const fetch_gid='5568';
"""+header[header.index('const running'):]+'\nprint(dns_port);'
   (p/'sfo').write_text(json.dumps(BASE))
   (p/'dhcp').write_text(json.dumps({'@dnsmasq[0]':{'.type':'dnsmasq','port':'1053'}}))
   env={**os.environ,'SFO_UCI_CONF_DIR':tmp,'SFO_DHCP_CONF_DIR':tmp}
   r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),'-e',code],capture_output=True,text=True,env=env)
   self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(r.stdout,'1053')
