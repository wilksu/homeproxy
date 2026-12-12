"""Real shell transactions, ucode/UCI logic and flock, with isolated device adapters."""
import copy,hashlib,json,os,pathlib,shutil,subprocess,sys,tempfile,time
from test_generator import BASE,ROOT,UCODE,CORE
from support.ucode import modules

URL='http://fixture.test/feed'
GROUP=hashlib.md5(URL.encode()).hexdigest()
OLD='n'+hashlib.md5((GROUP+'\nold').encode()).hexdigest()
NEW='n'+hashlib.md5((GROUP+'\nnew').encode()).hexdigest()

class TransactionFixture:
 def __init__(self,state='1 1'):
  self.temp=tempfile.TemporaryDirectory();self.path=p=pathlib.Path(self.temp.name)
  self.scripts=p/'scripts';shutil.copytree(ROOT/'root/etc/homeproxy/scripts',self.scripts)
  for name in ['config','bin','run','data','check']:(p/name).mkdir()
  (p/'data/api.secret').write_text('0'*64)
  shutil.copytree(ROOT/'root/etc/homeproxy/resources',p/'data/resources')
  seed=ROOT/'root/etc/homeproxy/resources/cn.srs';sha=hashlib.sha256(seed.read_bytes()).hexdigest()
  resource=p/'data/resources/cn-ip'/sha;resource.mkdir(parents=True)
  shutil.copy(seed,resource/'rules.srs');(resource/'addresses.json').write_text('{"ipv4":["192.0.2.0/24"],"ipv6":[]}');(resource/'version').write_text(sha)
  (resource.parent/'current').symlink_to(sha)
  (p/'runtime').write_text(state)
  cfg=copy.deepcopy(BASE);cfg['profile_custom']['template']='custom';cfg['subscription']['subscription_url']=[URL]
  cfg[OLD]={'.type':'node','type':'socks','address':'192.0.2.8','port':'1080','label':'old','grouphash':GROUP,'node_id':OLD,'socks_version':'5'}
  self.write(cfg)
  (p/'feed').write_text('socks://192.0.2.8:1080#new')
  replacements={'/etc/homeproxy/scripts':str(self.scripts),'/etc/config':str(p/'config'),'/var/run/homeproxy':str(p/'run'),'/etc/init.d/homeproxy':str(p/'service'),'/etc/homeproxy/resources':str(p/'data/resources'),'/usr/share/homeproxy/compat.json':str(ROOT/'root/usr/share/homeproxy/compat.json'),'/etc/homeproxy/api.secret':str(p/'data/api.secret'),'/usr/bin/curl':str(p/'bin/curl')}
  for file in self.scripts.iterdir():
   if file.suffix not in ['.uc','.sh']:continue
   text=file.read_text()
   for source,target in replacements.items():text=text.replace(source,target)
   file.write_text(text)
  external=p/'external';external.mkdir();helper=modules(external)/'homeproxy.uc'
  self.scripts.joinpath('homeproxy.uc').write_text(helper.read_text().replace("'/etc/homeproxy'",repr(str(p/'data'))).replace("'/var/run/homeproxy'",repr(str(p/'run'))))
  self.scripts.joinpath('direct_fetch.sh').write_text('#!/bin/sh\nexec "$@"\n');self.scripts.joinpath('direct_fetch.sh').chmod(0o755)
  (p/'bin/ucode').write_text('#!/bin/sh\nexec '+shlex_quote(UCODE)+' -L '+shlex_quote(str(ROOT/'tests/support/*.uc'))+' -L '+shlex_quote(str(self.scripts/'*.uc'))+' "$@"\n')
  (p/'bin/sing-box').symlink_to(CORE)
  (p/'bin/jsonfilter').write_text('#!'+sys.executable+"\nimport json,sys\nprint(json.load(open(sys.argv[2]))[sys.argv[-1][2:]])\n")
  (p/'bin/sleep').write_text('#!/bin/sh\nexit 0\n')
  (p/'bin/curl').write_text('#!'+sys.executable+'''\nimport os,pathlib,sys,time
p=pathlib.Path(os.environ['FIXTURE']);(p/'fetch-started').touch()
while os.environ.get('BLOCK_FETCH')=='1' and not (p/'release-fetch').exists():time.sleep(.01)
if os.environ.get('FAILURE')=='fetch':sys.exit(22)
if '-o' in sys.argv:
 import shutil
 shutil.copy(p/'input.srs',sys.argv[sys.argv.index('-o')+1]);sys.exit(0)
print((p/'feed').read_text()+'\\n200',end='')
''')
  (p/'service').write_text('#!'+sys.executable+'''\nimport json,os,pathlib,subprocess,sys
p=pathlib.Path(os.environ['FIXTURE']);action=sys.argv[1];env=os.environ.copy()
with (p/'actions').open('a') as f:f.write(action+'\\n')
if action=='check_client':
 if env.get('FAILURE')=='validation':sys.exit(1)
 env['HP_OUTPUT_DIR']=str(p/'check')
 result=subprocess.run(['ucode',str(p/'scripts/generate_client.uc')],env=env,capture_output=True)
 if result.returncode:sys.stderr.buffer.write(result.stderr);sys.exit(result.returncode)
 sys.exit(subprocess.run([env['SING_BOX'],'check','-c',str(p/'check/sing-box-c.json')],capture_output=True).returncode)
if action in ['check_access','apply_access']:
 sys.exit(1 if env.get('FAILURE')=='firewall' else 0)
if action in ['restart','restart_core','start','stop']:
 assert pathlib.Path(env['HP_UCI_CONF_DIR'],'homeproxy').read_text()==(p/'config/homeproxy').read_text()
 assert pathlib.Path(env['HP_UCI_CONF_DIR'],env['HP_SHELL_CONFIG']).read_text()==(p/'config/homeproxy').read_text()
 assert list(pathlib.Path(env['HP_UCI_SAVE_DIR']).iterdir())==[]
 failure=env.get('FAILURE');first=not (p/'failed-once').exists()
 if first and failure in ['activation','exit','rollback-conflict','unrelated-edit']:
  (p/'failed-once').touch()
  if failure in ['rollback-conflict','unrelated-edit']:
   c=json.loads((p/'config/homeproxy').read_text());c['config' if failure=='rollback-conflict' else 'server']['log_level']='fatal';(p/'config/homeproxy').write_text(json.dumps(c))
  if failure=='exit':(p/'runtime').write_text('0 1');sys.exit(0)
  sys.exit(1)
 state='0 0' if action=='stop' else (env.get('HP_START_CLIENT','1')+' '+env.get('HP_START_SERVER','1')) if action in ['restart','start'] else os.environ['ORIGINAL_STATE']
 (p/'runtime').write_text(state)
''')
  for file in (p/'bin').iterdir():file.chmod(0o755)
  (p/'service').chmod(0o755)
  self.env={**os.environ,'PATH':str(p/'bin')+os.pathsep+os.environ['PATH'],'FIXTURE':str(p),'HP_TEST_LIVE_CONFIG':str(p/'config/homeproxy'),'HP_TEST_RUNTIME':str(p/'runtime'),'ORIGINAL_STATE':state,'SING_BOX':CORE}
  for key in ['HP_TEST_UCI','HP_TEST_UCI_SAVE','HP_UCI_CONF_DIR','HP_UCI_SAVE_DIR']:self.env.pop(key,None)
 def close(self):self.temp.cleanup()
 def __enter__(self):return self
 def __exit__(self,*_):self.close()
 def config(self):return json.loads((self.path/'config/homeproxy').read_text())
 def write(self,cfg):(self.path/'config/homeproxy').write_text(json.dumps(cfg))
 def revisions(self):
  result=subprocess.check_output(['ucode','-e',"import{cursor}from'uci';import{revisions}from'config_state';print(sprintf('%J',revisions(cursor())));"],env=self.env,text=True)
  return json.loads(result)
 def request(self,operation,**payload):
  revisions=self.revisions();id=payload.get('profile',{}).get('id') or payload.get('id')
  if id:revisions.setdefault('profile:'+id,'absent')
  return {'operation':operation,'revisions':revisions,**payload}
 def client(self,request,**env):return subprocess.run(['sh',str(self.scripts/'client_transaction.sh')],input=json.dumps(request),capture_output=True,text=True,env={**self.env,**env},timeout=15)
 def subscription(self,**env):return subprocess.run(['sh',str(self.scripts/'subscription-transaction.sh')],capture_output=True,text=True,env={**self.env,**env},timeout=15)
 def actions(self):return (self.path/'actions').read_text().splitlines() if (self.path/'actions').exists() else []
 def wait_file(self,name):
  deadline=time.monotonic()+5
  while not (self.path/name).exists():
   if time.monotonic()>deadline:raise AssertionError('Timed out waiting for '+name)
   time.sleep(.01)
 def start_subscription(self,**env):return subprocess.Popen(['sh',str(self.scripts/'subscription-transaction.sh')],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env={**self.env,**env},start_new_session=True)

def shlex_quote(value):
 import shlex
 return shlex.quote(value)
