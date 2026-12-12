"""Exercise the actual init helper with isolated procd and generator adapters."""
import os
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class CoreRestartTests(unittest.TestCase):
    def test_restart_updates_only_client_instance_without_touching_firewall_or_server(self):
        source = (ROOT / 'root/etc/init.d/homeproxy').read_text()
        helpers = source[source.index('load_homeproxy_config()'):source.index("# we don't know")] + source[source.index('start_client_instance()'):source.index('start_service()')]
        for failure in ['', 'generate', 'validate']:
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as work:
                work = pathlib.Path(work)
                (work / 'scripts').mkdir()
                (work / 'run').mkdir()
                (work / 'scripts/ensure_resources.sh').write_text('#!/bin/sh\nexit 0\n')
                (work / 'scripts/ensure_resources.sh').chmod(0o755)
                (work / 'run/sing-box-c.json').write_text('before')
                (work / 'run/sing-box-s.json').write_text('server')
                (work / 'run/fw4_post.nft').write_text('firewall')
                shell = '''set -eu
CONF=homeproxy
HP_DIR="$FIXTURE"
RUN_DIR="$FIXTURE/run"
PROG=sing-box
initscript=homeproxy
config_load() { :; }
config_get_bool() { eval "$1=0"; }
ucode() {
 case "$1" in
  *generate_client.uc)
   [ "$FAILURE" != generate ] || return 1
   echo 'after' > "$HP_OUTPUT_DIR/sing-box-c.json"
   echo '{}' > "$HP_OUTPUT_DIR/client-profile.json";;
  *validate.uc) [ "$FAILURE" != validate ];;
  *) return 99;;
 esac
}
chown() { :; }
procd_kill() { echo "delete:$*" >> "$FIXTURE/actions"; }
procd_running() { return 1; }
procd_open_service() { echo "service:$*" >> "$FIXTURE/actions"; }
procd_open_instance() { echo "instance:$*" >> "$FIXTURE/actions"; }
procd_close_service() { echo "close:$*" >> "$FIXTURE/actions"; }
procd_set_param() { :; }
procd_append_param() { :; }
procd_close_instance() { :; }
procd_add_jail() { :; }
procd_add_jail_mount() { :; }
procd_add_jail_mount_rw() { :; }
fw4() { echo forbidden >> "$FIXTURE/actions"; return 99; }
stop() { return 99; }
start() { return 99; }
''' + helpers + '\nrestart_core\n'
                result = subprocess.run(['sh', '-c', shell], capture_output=True, text=True,
                                        env={**os.environ, 'FIXTURE': str(work), 'FAILURE': failure})
                self.assertEqual(result.returncode == 0, not failure, result.stderr)
                self.assertEqual((work / 'run/sing-box-s.json').read_text(), 'server')
                self.assertEqual((work / 'run/fw4_post.nft').read_text(), 'firewall')
                self.assertEqual(list((work / 'run').glob('core.*')), [])
                if failure:
                    self.assertFalse((work / 'actions').exists())
                    self.assertEqual((work / 'run/sing-box-c.json').read_text(), 'before')
                else:
                    self.assertEqual((work / 'actions').read_text().splitlines(), [
                        'delete:homeproxy sing-box-c', 'service:homeproxy homeproxy',
                        'instance:sing-box-c', 'close:add'])
                    self.assertEqual((work / 'run/sing-box-c.json').read_text().strip(), 'after')
