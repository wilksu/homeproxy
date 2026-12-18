"""Daily maintenance skips scheduled subscription updates when auto_update is off and runs when on."""
import os, pathlib, subprocess, tempfile, unittest
from test_generator import ROOT

class MaintenanceTests(unittest.TestCase):
 def test_cron_respects_auto_update_setting(self):
  for enabled in ['0','1']:
   with self.subTest(auto_update=enabled),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp)
    for name,body in [('uci','#!/bin/sh\necho "$AUTO_UPDATE"\n'),('subscription-transaction.sh','#!/bin/sh\ntouch "$FIXTURE/ran"\n')]:
     (p/name).write_text(body);(p/name).chmod(0o755)
    source=(ROOT/'root/etc/sfo/scripts/update_crond.sh').read_text().replace('/etc/sfo/scripts',tmp)
    r=subprocess.run(['sh','-c',source],env={**os.environ,'PATH':tmp+':'+os.environ['PATH'],'FIXTURE':tmp,'AUTO_UPDATE':enabled},capture_output=True,text=True)
    self.assertEqual(r.returncode,0,r.stderr)
    self.assertEqual((p/'ran').exists(),enabled=='1')
