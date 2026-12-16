"""Execute the real init preparation and firewall generator with isolated inputs."""
import json, os, pathlib, subprocess, tempfile, unittest
from test_generator import ROOT, UCODE


class InstanceSelectionTests(unittest.TestCase):
 def test_prepare_skips_dormant_invalid_instance(self):
  source=(ROOT/'root/etc/init.d/sfo').read_text()
  prepare=source[source.index('load_sfo_config()'):source.index("# we don't know")]+source[source.index('prepare_configs_inner()'):source.index('install_configs()')]
  for client,server,bad,success in [('1','0','server',True),('0','1','client',True),('1','1','server',False),('1','1','client',False),('1','1','firewall',False),('unset','unset','server',False)]:
   with self.subTest(client=client,server=server,bad=bad),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp);(p/'scripts').mkdir();(p/'run').mkdir()
    (p/'scripts/prepare.sh').write_text('#!/bin/sh\nexit 0\n');(p/'scripts/prepare.sh').chmod(0o755)
    (p/'scripts/ensure_resources.sh').write_text('#!/bin/sh\nexit 0\n');(p/'scripts/ensure_resources.sh').chmod(0o755)
    script='''set -eu
CONF=sfo
SFO_DIR="$FIXTURE"
RUN_DIR="$FIXTURE/run"
LOG_PATH="$FIXTURE/log"
SFO_PREPARED_DIR=''
config_load() { :; }
config_get() { :; }
config_get_bool() { eval "$1=1"; }
log() { :; }
check_homeproxy_conflict() { :; }
utpl() { :; }
nft() { [ "$BAD" != firewall ]; }
ucode() {
 case "$2" in
  *generate_client.uc) instance=client;;
  *generate_server.uc) instance=server;;
  *validate.uc) return 0;;
 esac
 echo "$instance" >> "$FIXTURE/generated"
 [ "$instance" != "$BAD" ] || return 1
 echo '{}' > "$SFO_OUTPUT_DIR/sing-box-$instance.json"
}
'''+prepare+'\nprepare_configs\n'
    env={**os.environ,'FIXTURE':tmp,'BAD':bad}
    for key,value in [('SFO_START_CLIENT',client),('SFO_START_SERVER',server)]:
     env.pop(key,None)
     if value!='unset':env[key]=value
    r=subprocess.run(['sh','-c',script],env=env,capture_output=True,text=True)
    self.assertEqual(r.returncode==0,success,r.stderr)
    generated=(p/'generated').read_text().splitlines()
    if success:self.assertEqual(generated,['server' if client=='0' else 'client'])

 @unittest.skipUnless(UCODE,'UCODE is required')
 def test_firewall_uses_same_instance_selection_and_clears_stale_files(self):
  for client,server in [('1','0'),('0','1'),('0','0'),('1','1'),('unset','unset')]:
   with self.subTest(client=client,server=server),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp)
    (p/'sfo.uc').write_text("export const SFO_DIR='/etc/sfo'; export const RUN_DIR="+json.dumps(tmp)+"; export function isEmpty(v) { return !length(v); };")
    cfg={'config':{'.type':'sfo','enabled':'1','proxy_mode':'tun'},'server':{'.type':'sfo','enabled':'1'},'listener':{'.type':'server','enabled':'1','firewall':'1','port':'16666'}}
    (p/'uci.json').write_text(json.dumps(cfg))
    for name in ['input','forward']:(p/f'fw4_{name}.nft').write_text('stale')
    env={**os.environ,'SFO_TEST_UCI':str(p/'uci.json')}
    for key,value in [('SFO_START_CLIENT',client),('SFO_START_SERVER',server)]:
     env.pop(key,None)
     if value!='unset':env[key]=value
    r=subprocess.run([UCODE,'-L',str(ROOT/'tests/support/*.uc'),'-L',str(p/'*.uc'),str(ROOT/'root/etc/sfo/scripts/firewall_pre.uc')],env=env,capture_output=True,text=True)
    self.assertEqual(r.returncode,0,r.stderr)
    contents='\n'.join(f.read_text() for f in p.glob('*.nft'))
    self.assertEqual('singtun0' in contents,client!='0')
    self.assertEqual('16666' in contents,server!='0')
    self.assertNotIn('stale',contents)

 @unittest.skipUnless(UCODE,'UCODE is required')
 def test_check_homeproxy_conflict_blocks_when_homeproxy_running(self):
  source=(ROOT/'root/etc/init.d/sfo').read_text()
  fn=source[source.index('check_homeproxy_conflict()'):source.index('# Build and check candidates')]
  for case_name,env_extra,expect_ok in [
   ('idle',{'SFO_TEST_HOMEPROXY_RUNNING':'0'},True),
   ('ubus_running',{'SFO_TEST_HOMEPROXY_RUNNING':'1'},False),
   ('proc_running',{'SFO_TEST_HOMEPROXY_RUNNING':'0','SIMULATE_PROC':'1'},False),
  ]:
   with self.subTest(case=case_name),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp)
    (p/'sfo.uc').write_text("export const SFO_DIR='/etc/sfo'; export const RUN_DIR='/var/run/sfo'; export function isEmpty(v) { return !length(v); };")
    proc_dir=p/'proc';proc_dir.mkdir()
    if env_extra.pop('SIMULATE_PROC',None):
     (proc_dir/'999').mkdir();(proc_dir/'999/cmdline').write_bytes(b'/usr/bin/sing-box\x00run\x00--config\x00/var/run/homeproxy/sing-box-c.json\x00')
    script=f'''set -eu
LOG_PATH="$FIXTURE/log"
log() {{ echo "$*" >> "$LOG_PATH"; }}
ucode() {{ {UCODE!r} -L "$FIXTURE/*.uc" -L {str(ROOT/'tests/support/*.uc')!r} "$@"; }}
{fn}
check_homeproxy_conflict
'''
    r=subprocess.run(['sh','-c',script],env={**os.environ,'FIXTURE':tmp,'SFO_PROC_ROOT':str(proc_dir),**env_extra},capture_output=True,text=True)
    self.assertEqual(r.returncode==0,expect_ok,r.stderr)
    if not expect_ok:self.assertIn('HomeProxy is currently running',r.stderr)

 @unittest.skipUnless(UCODE,'UCODE is required')
 def test_stop_and_service_stopped_only_tear_down_owned_dataplane(self):
  source=(ROOT/'root/etc/init.d/sfo').read_text()
  funcs=(
   source[source.index('load_sfo_config()'):source.index("# we don't know")]
   +source[source.index('check_homeproxy_conflict()'):source.index('# Build and check candidates')]
   +source[source.index('install_configs()'):source.index('restart()')]
   +source[source.index('start_client_instance()'):source.index('reload_service()')]
  )
  def run_shell(work,cmd,hp_running='0',proxy_mode='tun'):
   (work/'sfo.uc').write_text("export const SFO_DIR='/etc/sfo'; export const RUN_DIR='/var/run/sfo'; export function isEmpty(v) { return !length(v); };")
   script=f'''set -eu
CONF=sfo
PROG=/bin/true
initscript=sfo
SFO_DIR="$FIXTURE"
RUN_DIR="$FIXTURE/run"
LOG_PATH="$FIXTURE/log"
DNSMASQ_DIR="$FIXTURE/dnsmasq.d/dnsmasq-sfo.d"
mkdir -p "$FIXTURE/scripts" "$FIXTURE/crontabs" "$FIXTURE/dnsmasq.d" "$FIXTURE/bin" "$RUN_DIR"
cat <<'EOF' > "$FIXTURE/bin/sing-box"; chmod +x "$FIXTURE/bin/sing-box"
#!/bin/sh
echo "sing-box version 1.14.6"
EOF
PATH="$FIXTURE/bin:$PATH"
cat <<'EOF' > "$FIXTURE/cron-bin"; chmod +x "$FIXTURE/cron-bin"
#!/bin/sh
echo "cron:$*" >> "$FIXTURE/calls"
EOF
cat <<'EOF' > "$FIXTURE/dnsmasq-bin"; chmod +x "$FIXTURE/dnsmasq-bin"
#!/bin/sh
echo "dnsmasq:$*" >> "$FIXTURE/calls"
EOF
touch "$FIXTURE/crontabs/root"
config_load() {{ :; }}
config_get() {{
 eval "$1=\\"${{4:-}}\\""
}}
config_get_bool() {{ eval "$1=1"; }}
log() {{ echo "$*" >> "$LOG_PATH"; }}
mkdir_p() {{ :; }}
chown() {{ echo "chown:$*" >> "$FIXTURE/chown-calls"; }}
chmod() {{ command chmod "$@"; }}
ip() {{
 echo "ip:$*" >> "$FIXTURE/calls"
 if [ "${{FAIL_IP_OP:-}}" != "" ] && echo "$*" | "$grep_orig" -q "$FAIL_IP_OP"; then
  return 1
 fi
}}
fw4() {{ echo "fw4:$*" >> "$FIXTURE/calls"; }}
grep_orig=$(command -v grep)
ucode() {{
 if [ "${{1:-}}" = -e ]; then {UCODE!r} -L "$FIXTURE/*.uc" -L {str(ROOT/'tests/support/*.uc')!r} "$@"; return $?; fi
 case "${{1:-}}:${{2:-}}" in
  *profile_value.uc:proxy_mode) echo "{proxy_mode}";;
  *profile_value.uc:ipv6_support) echo "1";;
  *firewall_pre.uc*) echo "pre" > "$RUN_DIR/fw4_forward.nft";;
  *) :;;
 esac
}}
procd_open_instance() {{ :; }}
procd_set_param() {{ :; }}
procd_append_param() {{ :; }}
procd_close_instance() {{ :; }}
procd_add_jail() {{ :; }}
procd_add_jail_mount() {{ :; }}
procd_add_jail_mount_rw() {{ :; }}
sleep() {{ :; }}
'''+funcs.replace('/etc/crontabs/root','$FIXTURE/crontabs/root').replace('/etc/init.d/cron','$FIXTURE/cron-bin').replace('/etc/init.d/dnsmasq','$FIXTURE/dnsmasq-bin')+f'\n{cmd}\n'
   return subprocess.run(['sh','-c',script],env={**os.environ,'FIXTURE':str(work),'SFO_TEST_HOMEPROXY_RUNNING':hp_running},capture_output=True,text=True)

  # 1. Idle / never-started stop + service_stopped leaves shared HomeProxy routes/TUN/fw4 untouched.
  with tempfile.TemporaryDirectory() as tmp:
   w=pathlib.Path(tmp)
   r=run_shell(w,'SFO_PREPARED_DIR=""\nstop_service\nservice_stopped',hp_running='1')
   self.assertEqual(r.returncode,0,r.stderr)
   self.assertFalse((w/'calls').exists(),(w/'calls').read_text() if (w/'calls').exists() else '')

  # 2. Blocked start refuses before installing configs and subsequent stop performs no ip/fw4 cleanup.
  with tempfile.TemporaryDirectory() as tmp:
   w=pathlib.Path(tmp);prep=w/'prep';prep.mkdir();(prep/'sing-box-c.json').write_text('{"x":1}')
   r=run_shell(w,f'SFO_PREPARED_DIR={str(prep)!r}\nstart_service',hp_running='1')
   self.assertNotEqual(r.returncode,0)
   self.assertFalse((w/'run/sing-box-c.json').exists())
   self.assertFalse((w/'run/state/dataplane.state').exists())
   r2=run_shell(w,'SFO_PREPARED_DIR=""\nstop_service\nservice_stopped',hp_running='1')
   self.assertEqual(r2.returncode,0,r2.stderr)
   self.assertFalse((w/'calls').exists())

  # 3. Active SFO writes ownership state and tears down its own routes, TUN, dnsmasq and fw4 on stop.
  with tempfile.TemporaryDirectory() as tmp:
   w=pathlib.Path(tmp);prep=w/'prep';prep.mkdir();(prep/'sing-box-c.json').write_text('{"x":1}')
   r=run_shell(w,f'SFO_PREPARED_DIR={str(prep)!r}\nstart_service',hp_running='0',proxy_mode='tun')
   self.assertEqual(r.returncode,0,r.stderr)
   self.assertTrue((w/'run/state/dataplane.state').exists())
   self.assertTrue((w/'run/state/tun.state').exists())
   (w/'calls').unlink()
   r2=run_shell(w,'SFO_PREPARED_DIR=""\nstop_service\nservice_stopped',hp_running='0')
   self.assertEqual(r2.returncode,0,r2.stderr)
   calls=(w/'calls').read_text()
   self.assertIn('ip:rule del fwmark 102 table 100',calls)
   self.assertIn('ip:tuntap del mode tun name singtun0',calls)
   self.assertIn('fw4:reload',calls)
   self.assertIn('dnsmasq:restart',calls)
   self.assertFalse((w/'run/state/dataplane.state').exists())
   self.assertFalse((w/'run/state/tun.state').exists())

  # 4. TUN creation failure does not write tun.state or delete a pre-existing TUN device on stop.
  with tempfile.TemporaryDirectory() as tmp:
   w=pathlib.Path(tmp);prep=w/'prep';prep.mkdir();(prep/'sing-box-c.json').write_text('{"x":1}');(prep/'fw4_post.nft').write_text('chain x {}')
   r=run_shell(w,f'FAIL_IP_OP="tuntap add"\nSFO_PREPARED_DIR={str(prep)!r}\nstart_service',hp_running='0',proxy_mode='tun')
   self.assertNotEqual(r.returncode,0)
   self.assertFalse((w/'run/state/tun.state').exists())
   self.assertFalse((w/'run/state/dataplane.state').exists())
   calls=(w/'calls').read_text() if (w/'calls').exists() else ''
   self.assertNotIn('dnsmasq:',calls)
   self.assertNotIn('tuntap del',calls)
   (w/'calls').unlink(missing_ok=True)
   r2=run_shell(w,'SFO_PREPARED_DIR=""\nstop_service\nservice_stopped',hp_running='0')
   self.assertEqual(r2.returncode,0,r2.stderr)
   self.assertNotIn('tuntap del',(w/'calls').read_text() if (w/'calls').exists() else '')

  # 5. Failure after TUN creation rolls back only the newly created TUN device and clears state files.
  with tempfile.TemporaryDirectory() as tmp:
   w=pathlib.Path(tmp);prep=w/'prep';prep.mkdir();(prep/'sing-box-c.json').write_text('{"x":1}');(prep/'fw4_post.nft').write_text('chain x {}')
   r=run_shell(w,f'FAIL_IP_OP="link set singtun0 up"\nSFO_PREPARED_DIR={str(prep)!r}\nstart_service',hp_running='0',proxy_mode='tun')
   self.assertNotEqual(r.returncode,0)
   self.assertIn('ip:tuntap del mode tun name singtun0',(w/'calls').read_text())
   self.assertFalse((w/'run/state/tun.state').exists())
   self.assertFalse((w/'run/state/dataplane.state').exists())

  # 6. Runtime ownership stays minimal (no chown -R on RUN_DIR) and state parser ignores shell injection.
  with tempfile.TemporaryDirectory() as tmp:
   w=pathlib.Path(tmp);prep=w/'prep';prep.mkdir();(prep/'sing-box-c.json').write_text('{"x":1}');(prep/'sing-box-s.json').write_text('{"y":1}')
   r=run_shell(w,f'SFO_PREPARED_DIR={str(prep)!r}\nstart_service',hp_running='0',proxy_mode='tun')
   self.assertEqual(r.returncode,0,r.stderr)
   chown_calls=(w/'chown-calls').read_text().splitlines()
   self.assertFalse(any('-R' in c for c in chown_calls),chown_calls)
   singbox_chowns=[c for c in chown_calls if 'sing-box:sing-box' in c]
   self.assertTrue(all(any(c.endswith(f) for f in ('/sing-box-c.json','/sing-box-c.log','/sing-box-s.json','/sing-box-s.log')) for c in singbox_chowns),singbox_chowns)
   self.assertEqual((w/'run/state').stat().st_mode&0o777,0o700)
   self.assertEqual((w/'run').stat().st_mode&0o777,0o755)
   (w/'run/state/dataplane.state').write_text(f'client_active=1\nproxy_mode=tun\ntable_mark=100\ntun_mark=102\ntun_name=$(touch {w}/pwned1)\n$(touch {w}/pwned2)=1\n')
   (w/'run/state/tun.state').write_text(f'tun_name=$(touch {w}/pwned3)\n')
   (w/'calls').unlink(missing_ok=True)
   r2=run_shell(w,'SFO_PREPARED_DIR=""\nstop_service\nservice_stopped',hp_running='0')
   self.assertEqual(r2.returncode,0,r2.stderr)
   for pwned in ['pwned1','pwned2','pwned3']:self.assertFalse((w/pwned).exists())
   stop_calls=(w/'calls').read_text() if (w/'calls').exists() else ''
   self.assertNotIn('pwned',stop_calls)
   self.assertNotIn('tuntap del',stop_calls)
