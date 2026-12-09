"""Only a pure IP rule-set can become an unconditional kernel exclusion."""
import json, pathlib, subprocess, tempfile, unittest
from support.ucode import ROOT, UCODE

@unittest.skipUnless(UCODE,'UCODE required')
class IPResourceTests(unittest.TestCase):
 def convert(self,rules):
  with tempfile.TemporaryDirectory() as tmp:
   p=pathlib.Path(tmp);source=p/'source.json';out=p/'addresses.json';source.write_text(json.dumps({'version':3,'rules':rules}))
   r=subprocess.run([UCODE,str(ROOT/'root/etc/homeproxy/scripts/ip_resource.uc'),str(source),str(out)],capture_output=True,text=True)
   return r,json.loads(out.read_text()) if out.exists() else None
 def test_families_are_derived_from_the_same_source(self):
  r,data=self.convert([{'ip_cidr':['1.0.1.0/24','2001:db8::/32']},{'ip_cidr':['223.0.0.0/8']}])
  self.assertEqual(r.returncode,0,r.stderr)
  self.assertEqual(data,{'ipv4':['1.0.1.0/24','223.0.0.0/8'],'ipv6':['2001:db8::/32']})
 def test_conditional_empty_and_malformed_sets_cannot_activate(self):
  for rules in [[],[{'domain':['example.test'],'ip_cidr':['1.0.1.0/24']}],[{'type':'logical','rules':[]}],[{'ip_cidr':['1.0.1.0/24; flush ruleset']}],[{'ip_cidr':None}]]:
   with self.subTest(rules=rules):
    r,data=self.convert(rules);self.assertNotEqual(r.returncode,0);self.assertIsNone(data)
