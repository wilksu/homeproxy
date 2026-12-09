"""Daily maintenance delegates one atomic update, even when feed updates are off."""
import os, pathlib, subprocess, tempfile, unittest
from test_generator import ROOT

class MaintenanceTests(unittest.TestCase):
 def test_cron_preserves_subscription_preference_and_delegates_resources(self):
  for enabled in ['0','1']:
   with self.subTest(auto_update=enabled),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp)
    for name,body in [('uci','#!/bin/sh\necho "$AUTO_UPDATE"\n'),('subscription-transaction.sh','#!/bin/sh\nprintf "%s %s" "$HP_SKIP_SUBSCRIPTIONS" "$HP_UPDATE_RESOURCES" > "$FIXTURE/flags"\n')]:
     (p/name).write_text(body);(p/name).chmod(0o755)
    source=(ROOT/'root/etc/homeproxy/scripts/update_crond.sh').read_text().replace('/etc/homeproxy/scripts',tmp)
    r=subprocess.run(['sh','-c',source],env={**os.environ,'PATH':tmp+':'+os.environ['PATH'],'FIXTURE':tmp,'AUTO_UPDATE':enabled},capture_output=True,text=True)
    self.assertEqual(r.returncode,0,r.stderr)
    self.assertEqual((p/'flags').read_text(),('0' if enabled=='1' else '1')+' 1')
