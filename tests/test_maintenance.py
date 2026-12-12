"""Daily maintenance delegates one atomic update, even when feed updates are off."""
import os, pathlib, subprocess, tempfile, unittest
from test_generator import ROOT

class MaintenanceTests(unittest.TestCase):
 def test_manual_resource_update_runs_nonexecutable_transaction_through_shell(self):
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp)
   (p/'transaction_common.sh').write_text('')
   transaction=p/'subscription-transaction.sh'
   transaction.write_text('printf "%s %s %s" "$SFO_SKIP_SUBSCRIPTIONS" "$SFO_UPDATE_RESOURCES" "$SFO_FORCE_RESOURCE" > "$FIXTURE/flags"\n')
   transaction.chmod(0o644)
   source=(ROOT/'root/etc/sfo/scripts/update_resources.sh').read_text().replace('/etc/sfo/scripts',tmp).replace('/var/run/sfo',tmp)
   result=subprocess.run(['sh','-c',source,'update_resources.sh','cn_ip'],env={**os.environ,'FIXTURE':tmp},capture_output=True,text=True)
   self.assertEqual(result.returncode,0,result.stderr)
   self.assertEqual((p/'flags').read_text(),'1 1 1')

 def test_cron_preserves_subscription_preference_and_delegates_resources(self):
  for enabled in ['0','1']:
   with self.subTest(auto_update=enabled),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp)
    for name,body in [('uci','#!/bin/sh\necho "$AUTO_UPDATE"\n'),('subscription-transaction.sh','#!/bin/sh\nprintf "%s %s" "$SFO_SKIP_SUBSCRIPTIONS" "$SFO_UPDATE_RESOURCES" > "$FIXTURE/flags"\n')]:
     (p/name).write_text(body);(p/name).chmod(0o755)
    source=(ROOT/'root/etc/sfo/scripts/update_crond.sh').read_text().replace('/etc/sfo/scripts',tmp)
    r=subprocess.run(['sh','-c',source],env={**os.environ,'PATH':tmp+':'+os.environ['PATH'],'FIXTURE':tmp,'AUTO_UPDATE':enabled},capture_output=True,text=True)
    self.assertEqual(r.returncode,0,r.stderr)
    self.assertEqual((p/'flags').read_text(),('0' if enabled=='1' else '1')+' 1')
