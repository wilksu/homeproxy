"""Real 1.14 cold starts: bundled domain rules work before remote downloads."""
from contextlib import contextmanager
import http.server
import ipaddress
import json
import pathlib
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from test_generator import ROOT, CORE


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class RuleSeedBootTests(unittest.TestCase):
    def config(self, directory, seed, url=None, direct_download=False):
        port = free_port()
        return {
            'log': {'level': 'debug', 'timestamp': False},
            'experimental': {'cache_file': {'enabled': True, 'path': str(directory / 'cold.db')}},
            'inbounds': [{'type': 'mixed', 'listen': '127.0.0.1', 'listen_port': port}],
            'outbounds': [
                {'type': 'socks', 'tag': 'unavailable', 'server': '127.0.0.1', 'server_port': free_port()},
                {'type': 'direct', 'tag': 'direct-out'}],
            'http_clients': [{'tag': 'download', **({} if direct_download else {'detour': 'unavailable'})}],
            'route': {
                'rules': [{'rule_set': 'seed', 'action': 'reject'}], 'final': 'unavailable',
                'rule_set': [{'type': 'remote', 'tag': 'seed', 'format': 'binary',
                              'url': url or 'https://rules.example.invalid/not-accessible.srs',
                              'initial_path': str(seed), 'http_client': 'download', 'update_interval': '100ms'}]}
        }

    @contextmanager
    def running(self, directory, cfg, name='run'):
        path = directory / (name + '.json')
        path.write_text(json.dumps(cfg))
        logfile = directory / (name + '.log')
        with logfile.open('w') as stream:
            process = subprocess.Popen([CORE, 'run', '-c', str(path)], stdout=stream, stderr=stream)
            try:
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline and process.poll() is None:
                    try:
                        with socket.create_connection(('127.0.0.1', cfg['inbounds'][0]['listen_port']), .1):
                            break
                    except OSError:
                        time.sleep(.025)
                else:
                    self.fail('Core did not start: ' + logfile.read_text())
                yield process, logfile
            finally:
                if process.poll() is None:
                    process.terminate()
                process.wait(timeout=3)

    def request(self, cfg, target):
        # All fallback and download destinations are local; no Internet access is needed.
        with socket.create_connection(('127.0.0.1', cfg['inbounds'][0]['listen_port']), 1) as sock:
            sock.settimeout(1)
            sock.sendall(b'\x05\x01\x00')
            self.assertEqual(sock.recv(2), b'\x05\x00')
            try:
                address = ipaddress.ip_address(target)
                payload = (b'\x01' if address.version == 4 else b'\x04') + address.packed
            except ValueError:
                host = target.lstrip('.').encode()
                payload = b'\x03' + bytes([len(host)]) + host
            sock.sendall(b'\x05\x01\x00' + payload + b'\x00\x50')
            try:
                sock.recv(50)
            except OSError:
                pass

    def log(self, path):
        return re.sub(r'\x1b\[[0-9;]*m', '', path.read_text())

    def wait_log(self, path, marker):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            log = self.log(path)
            if marker in log:
                return log
            time.sleep(.025)
        self.fail('Missing core event ' + marker + ': ' + self.log(path))

    def test_all_bundled_snapshots_boot_and_match_with_empty_cache_and_failed_proxy(self):
        for filename in ['geosite-gfw.srs', 'geosite-geolocation-cn.srs', 'cn.srs']:
            with self.subTest(seed=filename), tempfile.TemporaryDirectory() as tmp:
                directory = pathlib.Path(tmp)
                seed = ROOT / 'root/etc/sfo/resources' / filename
                source = directory / 'decoded.json'
                subprocess.run([CORE, 'rule-set', 'decompile', '--output', str(source), str(seed)], check=True, capture_output=True)
                rules = json.loads(source.read_text())['rules']
                if filename == 'cn.srs':
                    cidr = next((c[0] if isinstance(c, list) else c) for rule in rules for c in [rule.get('ip_cidr')] if c)
                    net = ipaddress.ip_network(cidr, strict=False)
                    target = str(next(net.hosts(), net.network_address))
                else:
                    target = next(rule['domain'][0] if rule.get('domain') else rule['domain_suffix'][0]
                                  for rule in rules if rule.get('domain') or rule.get('domain_suffix'))
                cfg = self.config(directory, seed)
                self.assertFalse((directory / 'cold.db').exists())
                with self.running(directory, cfg) as (process, log):
                    self.request(cfg, target)
                    self.wait_log(log, 'rule_set=seed => reject')
                    self.wait_log(log, 'connection refused')
                    self.assertIsNone(process.poll(), 'failed update must leave the seeded core running')

    def test_successful_update_is_cached_and_preferred_to_bad_initial_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = pathlib.Path(tmp)
            source = directory / 'update.json'
            source.write_text(json.dumps({'version': 3, 'rules': [{'domain': ['cached.test']}]}))
            remote = directory / 'update.srs'
            subprocess.run([CORE, 'rule-set', 'compile', '--output', str(remote), str(source)], check=True, capture_output=True)
            payload = remote.read_bytes()
            class Handler(http.server.BaseHTTPRequestHandler):
                def do_GET(self):
                    self.send_response(200)
                    self.send_header('Content-Length', str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                def log_message(self, *args):
                    pass
            server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            seed = directory / 'initial.srs'
            shutil.copy(ROOT / 'root/etc/sfo/resources/geosite-gfw.srs', seed)
            cfg = self.config(directory, seed, f'http://127.0.0.1:{server.server_port}/rules.srs', True)
            try:
                with self.running(directory, cfg, 'update') as (_, log):
                    deadline = time.monotonic() + 3
                    while time.monotonic() < deadline:
                        self.request(cfg, 'cached.test')
                        if 'rule_set=seed => reject' in self.log(log):
                            break
                        time.sleep(.025)
                    else:
                        self.fail('Updated rules were not used: ' + self.log(log))
                    self.wait_log(log, 'updated rule-set seed')
            finally:
                server.shutdown()
                server.server_close()
                worker.join(timeout=2)
            seed.write_bytes(b'broken initial snapshot')
            cfg['inbounds'][0]['listen_port'] = free_port()
            with self.running(directory, cfg, 'cached') as (process, log):
                self.request(cfg, 'cached.test')
                self.wait_log(log, 'rule_set=seed => reject')
                self.wait_log(log, 'connection refused')
                self.assertIsNone(process.poll())

    def test_missing_or_corrupt_snapshot_without_cache_fails_closed(self):
        for content in [None, b'not an SRS']:
            with self.subTest(content=content), tempfile.TemporaryDirectory() as tmp:
                directory = pathlib.Path(tmp)
                seed = directory / 'initial.srs'
                if content is not None:
                    seed.write_bytes(content)
                cfg = self.config(directory, seed)
                path = directory / 'bad.json'
                path.write_text(json.dumps(cfg))
                result = subprocess.run([CORE, 'run', '-c', str(path)], capture_output=True, text=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('sing-box started', result.stdout + result.stderr)
