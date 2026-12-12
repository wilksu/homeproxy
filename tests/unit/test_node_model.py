import json,os,pathlib,subprocess,tempfile,unittest
from support.ucode import ROOT,UCODE
@unittest.skipUnless(UCODE,'UCODE required')
class NodeModelTests(unittest.TestCase):
 def resolve(self,nodes,id='target'):
  with tempfile.TemporaryDirectory() as tmp:
   path=pathlib.Path(tmp);(path/'config.json').write_text(json.dumps(nodes))
   (path/'test.uc').write_text("import{cursor}from'uci';import{nodeModel}from'node_model';try{print(sprintf('%J',{node:nodeModel(cursor()).validate("+json.dumps(id)+")}));}catch(e){print(sprintf('%J',{error:''+e}));}")
   r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),str(path/'test.uc')],env={**os.environ,'SFO_TEST_UCI':str(path/'config.json')},capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr);return json.loads(r.stdout)
 def fixture(self):
  return {'base':{'.type':'node','type':'socks','address':'192.0.2.1','port':'1080'},'target':{'.type':'node','type':'socks','address':'192.0.2.3','port':'1080','node_detour':'up'},'up':{'.type':'node','type':'socks','address':'192.0.2.2','port':'1080'}}
 def test_detour_and_missing_node_checks(self):
  c=self.fixture();self.assertEqual(self.resolve(c)['node']['node_detour'],'up')
  c['target']['node_detour']='gone';self.assertIn('missing',self.resolve(c)['error'])
 def test_mixed_group_detour_cycle_and_invalid_default(self):
  c=self.fixture();c['up']={'.type':'node','type':'selector','group_nodes':['target']};self.assertIn('Circular',self.resolve(c)['error'])
  c['up']['group_nodes']=['base'];c['up']['group_default']='target';self.assertIn('Default',self.resolve(c)['error'])
 def test_stored_remote_tailscale_is_blocked_but_manual_is_kept(self):
  c={'target':{'.type':'node','type':'tailscale','grouphash':'remote','tailscale_ssh_server':'1'}}
  self.assertIn('not permitted',self.resolve(c)['error'])
  c={'target':{'.type':'node','type':'tailscale','tailscale_ssh_server':'1'}}
  self.assertEqual(self.resolve(c)['node']['type'],'tailscale')
 def test_shared_dependency_graph_is_read_once_per_generation(self):
  nodes={'n0':{'.type':'node','type':'socks'},'n1':{'.type':'node','type':'socks'}}
  for i in range(2,100):nodes['n'+str(i)]={'.type':'node','type':'selector','group_nodes':['n'+str(i-1),'n'+str(i-2)]}
  code="import{nodeModel}from'node_model';const nodes="+json.dumps(nodes)+";let reads=0;const model=nodeModel({get_all:(c,id)=>{reads++;return nodes[id];}});for(let id in keys(nodes))model.validate(id);print(reads);"
  result=subprocess.run([UCODE,'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),'-e',code],capture_output=True,text=True,timeout=5)
  self.assertEqual(result.returncode,0,result.stderr);self.assertEqual(int(result.stdout),100)
 def test_failed_validation_does_not_poison_other_roots_or_hide_cycles(self):
  code="""import{nodeModel}from'node_model';
const nodes={cycle:{'.type':'node',type:'selector',group_nodes:['cycle']},valid:{'.type':'node',type:'socks'},missing:{'.type':'node',type:'selector',group_nodes:['absent']}};
const model=nodeModel({get_all:(c,id)=>nodes[id]});let errors=[];
for(let id in ['cycle','missing','cycle','missing'])try{model.validate(id);}catch(e){push(errors,''+e);}
printf('%J',{errors,node:model.validate('valid')});"""
  result=subprocess.run([UCODE,'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),'-e',code],capture_output=True,text=True)
  self.assertEqual(result.returncode,0,result.stderr);data=json.loads(result.stdout)
  self.assertEqual(len(data['errors']),4)
  self.assertTrue(all('Circular' in e for e in data['errors'][::2]))
  self.assertTrue(all('missing' in e for e in data['errors'][1::2]))
  self.assertEqual(data['node']['type'],'socks')
 def test_new_model_observes_changes_and_returned_records_are_independent(self):
  code="""import{nodeModel}from'node_model';
const nodes={base:{'.type':'node',type:'socks',password:'old'}};
const uci={get_all:(c,id)=>nodes[id]};const first=nodeModel(uci);
let returned=first.validate('base');returned.password='caller-edit';nodes.base={'.type':'node',type:'socks',password:'new'};
printf('%J',[first.validate('base').password,nodeModel(uci).validate('base').password]);"""
  result=subprocess.run([UCODE,'-L',str(ROOT/'root/etc/sfo/scripts/*.uc'),'-L',str(ROOT/'root/usr/share/ucode/*.uc'),'-e',code],capture_output=True,text=True)
  self.assertEqual(result.returncode,0,result.stderr);self.assertEqual(json.loads(result.stdout),['old','new'])
