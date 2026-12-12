"""Run the real client shell transaction against isolated UCI/service adapters."""
import json,os,pathlib,subprocess,sys,tempfile,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
class ClientTransactionTests(unittest.TestCase):
 def scenario(self,apply,state='1 0',failure='',lifecycle=''):
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp);(p/'config').mkdir();(p/'bin').mkdir();(p/'config/homeproxy').write_text('original');(p/'runtime').write_text(state)
   source=(ROOT/'root/etc/homeproxy/scripts/client_transaction.sh').read_text().replace('/etc/config',str(p/'config')).replace('/var/run/homeproxy',str(p/'run')).replace('/etc/init.d/homeproxy',str(p/'service'))
   (p/'transaction').write_text(source)
   fake='''import json,os,pathlib,sys
p=pathlib.Path(os.environ['FIXTURE']);a=sys.argv[1:];failure=os.environ['FAILURE']
if a[0]=='-e':
 if failure=='status':sys.exit(1)
 print((p/'runtime').read_text());sys.exit(0)
if a[1]=='refresh_runtime':sys.exit(0)
if a[1]=='get':print(json.dumps({'profiles':[],'revision':'new'}));sys.exit(0)
if failure=='revision':print(json.dumps({'error':'conflict'}));sys.exit(1)
(pathlib.Path(os.environ['HP_UCI_CONF_DIR'])/'homeproxy').write_text('candidate')
if failure=='concurrent':(p/'config/homeproxy').write_text('other edit')
print(json.dumps({'apply':os.environ['APPLY'],'lifecycle':os.environ['LIFECYCLE']}))
'''
   (p/'bin/ucode').write_text('#!'+sys.executable+'\n'+fake);(p/'bin/ucode').chmod(0o755)
   (p/'bin/uci').write_text('#!/bin/sh\nexit 0\n');(p/'bin/uci').chmod(0o755)
   (p/'bin/jsonfilter').write_text('#!'+sys.executable+"\nimport json,sys\nprint(json.load(open(sys.argv[2]))[sys.argv[-1][2:]])\n");(p/'bin/jsonfilter').chmod(0o755)
   (p/'bin/sleep').write_text('#!/bin/sh\nexit 0\n');(p/'bin/sleep').chmod(0o755)
   (p/'service').write_text('''#!/bin/sh
printf '%s:%s:%s\\n' "$1" "${HP_START_CLIENT:-}" "${HP_START_SERVER:-}" >> "$FIXTURE/actions"
case "$1" in
 check_client|check_access) [ "$FAILURE" != validation ] || exit 1;;
 apply_access) [ "$FAILURE" != firewall ] || exit 1;;
 stop) echo '0 0' > "$FIXTURE/runtime";;
 restart|restart_core)
  if [ "$FAILURE" = activation ] && [ "$(cat "$FIXTURE/config/homeproxy")" = candidate ]; then exit 1; fi
  if [ "$FAILURE" = rollback-conflict ]; then echo 'other edit' > "$FIXTURE/config/homeproxy";exit 1;fi
  [ "$1" != restart_core ] || exit 0
  printf '%s %s' "$HP_START_CLIENT" "$HP_START_SERVER" > "$FIXTURE/runtime";;
esac
''');(p/'service').chmod(0o755)
   r=subprocess.run(['sh',str(p/'transaction')],input='{}',text=True,capture_output=True,timeout=10,env={**os.environ,'PATH':str(p/'bin')+':'+os.environ['PATH'],'FIXTURE':tmp,'APPLY':apply,'FAILURE':failure,'LIFECYCLE':lifecycle})
   return r,(p/'config/homeproxy').read_text().strip(),(p/'runtime').read_text().strip(),(p/'actions').read_text().splitlines() if (p/'actions').exists() else [],(p/'run/subscription-update.lock').exists()
 def test_inactive_noop_and_running_state_masks(self):
  for apply,state in [('none','1 0'),('none','0 1'),('core','0 0'),('core','0 1'),('core_and_firewall','0 1'),('firewall','0 0')]:
   with self.subTest(apply=apply,state=state):
    r,c,running,actions,lock=self.scenario(apply,state);self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(c,'candidate');self.assertEqual(running,state);self.assertEqual(actions,[]);self.assertFalse(lock)
 def test_access_never_restarts_core_or_server(self):
  for state in ['1 0','1 1','0 0','0 1']:
   with self.subTest(state=state):
    r,c,running,actions,lock=self.scenario('firewall',state);self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(c,'candidate');self.assertEqual(running,state);self.assertEqual([x.split(':')[0] for x in actions],(['check_access','apply_access'] if state.startswith('1') else []));self.assertFalse(lock)
 def test_core_only_restart_preserves_server_and_never_uses_full_restart(self):
  for state in ['1 0','1 1']:
   r,c,running,actions,lock=self.scenario('core',state)
   self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(running,state)
   self.assertEqual([x.split(':')[0] for x in actions],['check_client','restart_core']);self.assertFalse(lock)
 def test_core_and_firewall_validates_both_before_full_restart(self):
  r,c,running,actions,lock=self.scenario('core_and_firewall','1 1')
  self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(running,'1 1')
  self.assertEqual([x.split(':')[0] for x in actions],['check_client','check_access','restart'])
 def test_explicit_enable_disable_is_separate_from_apply_enum(self):
  for lifecycle,state,target in [('start','0 1','1 1'),('stop','1 1','0 1'),('stop','1 0','0 0'),('start','1 0','1 0'),('stop','0 1','0 1')]:
   with self.subTest(lifecycle=lifecycle,state=state):
    r,c,running,actions,lock=self.scenario('none',state,lifecycle=lifecycle);self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(running,target);self.assertFalse(lock)
 def test_unknown_apply_level_is_rejected_without_committing(self):
  r,c,running,actions,lock=self.scenario('start')
  self.assertNotEqual(r.returncode,0);self.assertEqual(c,'original');self.assertEqual(actions,[])
 def test_failure_preserves_config_and_restores_actual_instances(self):
  for failure in ['validation','activation','firewall','revision','concurrent','status','rollback-conflict']:
   with self.subTest(failure=failure):
    r,c,running,actions,lock=self.scenario('firewall' if failure=='firewall' else 'core','1 1',failure);self.assertNotEqual(r.returncode,0);self.assertEqual(c,'other edit' if failure in ['concurrent','rollback-conflict'] else 'original');self.assertEqual(running,'1 1');self.assertFalse(lock);self.assertTrue(json.loads(r.stdout)['error'])
