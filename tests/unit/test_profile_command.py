"""Execute profile commands against isolated UCI fixtures and inspect apply scopes."""
import copy
import json
import os
import pathlib
import subprocess
import tempfile
import unittest

from test_generator import BASE, ROOT, UCODE


class ProfileCommandTests(unittest.TestCase):
    def config(self):
        config = copy.deepcopy(BASE)
        config['profile_custom']['template'] = 'custom'
        return config

    def command(self, operation, config=None, **payload):
        config = config or self.config()
        with tempfile.TemporaryDirectory() as work:
            work = pathlib.Path(work)
            source, saved, request = (work / name for name in ['source.json', 'saved.json', 'request.json'])
            source.write_text(json.dumps(config))
            original = source.read_bytes()
            environment = {**os.environ, 'SFO_TEST_UCI': str(source), 'SFO_TEST_UCI_SAVE': str(saved)}
            baseline = subprocess.check_output([UCODE, '-L', str(ROOT / 'tests/support/*.uc'),
                '-L', str(ROOT / 'root/etc/sfo/scripts/*.uc'), '-L', str(ROOT / 'root/usr/share/ucode/*.uc'), '-e',
                "import{cursor}from'uci';import{revisions}from'config_state';print(sprintf('%J',revisions(cursor())));"], env=environment, text=True)
            request.write_text(json.dumps({'operation': operation, 'revisions': json.loads(baseline), **payload}))
            result = subprocess.run(
                [UCODE, '-L', str(ROOT / 'tests/support/*.uc'),
                 '-L', str(ROOT / 'root/etc/sfo/scripts/*.uc'), '-L', str(ROOT / 'root/usr/share/ucode/*.uc'),
                 str(ROOT / 'root/etc/sfo/scripts/profile_command.uc'), 'stage', str(request)],
                env=environment, capture_output=True, text=True, timeout=10)
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual(result.stderr, '')
            return result.returncode, json.loads(result.stdout), json.loads(saved.read_text()) if saved.exists() else None

    def test_save_core_writes_only_nine_global_options_and_grades_environment_changes(self):
        config = self.config()
        names = ['proxy_mode', 'ipv6_support', 'bind_interface', 'log_level', 'tcpip_stack',
                 'udp_mapping', 'udp_filtering', 'udp_timeout', 'udp_nat_max']
        core = {key: config['config'][key] for key in names}
        for patch, expected in [({}, 'none'), ({'log_level': 'debug'}, 'core'),
                                ({'bind_interface': 'eth9'}, 'core'), ({'udp_timeout': '0'}, 'core'),
                                ({'tcpip_stack': 'mixed'}, 'core'), ({'udp_nat_max': '2048'}, 'core'),
                                ({'udp_mapping': 'address_dependent'}, 'core'),
                                ({'udp_filtering': 'address_dependent'}, 'core'),
                                ({'proxy_mode': 'tun'}, 'core_and_firewall'),
                                ({'ipv6_support': '0'}, 'core_and_firewall')]:
            with self.subTest(patch=patch):
                status, result, saved = self.command('save_core', config, core={**core, **patch})
                self.assertEqual(status, 0, result)
                self.assertEqual(result, {'apply': expected, 'lifecycle': ''})
                self.assertEqual({k: v for k, v in saved.items() if k != 'config'},
                                 {k: v for k, v in config.items() if k != 'config'})
                self.assertEqual({k: saved['config'][k] for k in names}, {**core, **patch})

    def test_save_core_rejects_profile_flags_unknown_keys_and_invalid_types_without_commit(self):
        for core in [None, [], {'sniff': '1'}, {'log_level': True}, {'ipv6_support': 'yes'},
                     {'proxy_mode': 'unknown'}, {'bind_interface': 'eth0;touch /tmp/bad'},
                     {'udp_timeout': '-1'}, {'udp_nat_max': '4294967296'}, {'udp_timeout': '1.2'},
                     {'udp_timeout': 'abc'}, {'udp_nat_max': '-1'}, {'udp_timeout': '4294967296'}]:
            with self.subTest(core=core):
                status, result, saved = self.command('save_core', core=core)
                self.assertNotEqual(status, 0)
                self.assertIn('error', result)
                self.assertIsNone(saved)

    def test_save_core_clears_udp_overrides_to_runtime_defaults(self):
        config = self.config()
        config['config'].update(udp_timeout='123', udp_nat_max='2048')
        names = ['proxy_mode', 'ipv6_support', 'bind_interface', 'log_level', 'tcpip_stack',
                 'udp_mapping', 'udp_filtering', 'udp_timeout', 'udp_nat_max']
        core = {key: config['config'][key] for key in names}
        core.update(udp_timeout='', udp_nat_max='')
        status, result, saved = self.command('save_core', config, core=core)
        self.assertEqual(status, 0, result)
        self.assertEqual(result['apply'], 'core')
        self.assertEqual(saved['config']['udp_timeout'], '')
        self.assertEqual(saved['config']['udp_nat_max'], '')

    def test_active_sniff_and_policy_edits_restart_core_and_metadata_edits_do_not(self):
        for patch, expected in [({'label': 'Renamed'}, 'none'), ({'sniff': '0'}, 'core')]:
            config = self.config()
            profile = {k: v for k, v in config['profile_custom'].items() if not k.startswith('.')}
            status, result, saved = self.command('save_profile', config,
                                                profile={'id': 'profile_custom', **profile, **patch})
            self.assertEqual(status, 0, result)
            self.assertEqual(result['apply'], expected)
            self.assertEqual(saved['config'], config['config'])

    def test_fakeip_add_change_remove_require_firewall_but_dns_metadata_does_not(self):
        for change, expected in [('add', 'core_and_firewall'), ('range', 'core_and_firewall'),
                                 ('remove', 'core_and_firewall'), ('tag', 'core'), ('order', 'none')]:
            with self.subTest(change=change):
                config = self.config()
                native = json.loads(config['profile_custom']['native'])
                fake = {'type': 'fakeip', 'tag': 'fake', 'inet4_range': '198.18.0.0/15', 'inet6_range': 'fdfe::/48'}
                if change != 'add':
                    native['dns']['servers'].append(fake)
                config['profile_custom']['native'] = json.dumps(native)
                candidate = copy.deepcopy(native)
                if change == 'add': candidate['dns']['servers'].append(fake)
                elif change == 'range': candidate['dns']['servers'][-1]['inet4_range'] = '198.19.0.0/16'
                elif change == 'remove': candidate['dns']['servers'].pop()
                elif change == 'tag': candidate['dns']['servers'][-1]['tag'] = 'renamed'
                elif change == 'order': candidate = dict(reversed(list(candidate.items())))
                profile = {k: v for k, v in config['profile_custom'].items() if not k.startswith('.')}
                status, result, saved = self.command('save_profile', config, profile={
                    **profile, 'id': 'profile_custom', 'native': json.dumps(candidate)})
                self.assertEqual(status, 0, result)
                self.assertEqual(result['apply'], expected)

    def test_inactive_profile_edits_and_equal_effective_switches_are_none(self):
        config = self.config()
        config['profile_other'] = copy.deepcopy(config['profile_custom'])
        profile = {k: v for k, v in config['profile_other'].items() if not k.startswith('.')}
        status, result, saved = self.command('save_profile', config,
                                            profile={'id': 'profile_other', **profile, 'sniff': '0'})
        self.assertEqual(status, 0, result)
        self.assertEqual(result['apply'], 'none')
        status, result, saved = self.command('activate_profile', config, id='profile_other')
        self.assertEqual(status, 0, result)
        self.assertEqual(result['apply'], 'none')
        self.assertEqual(saved['config']['active_policy'], 'profile_other')

    def test_access_is_firewall_only_and_power_is_an_explicit_lifecycle_transition(self):
        control = {'listen_interfaces': ['br-lan'], 'proxy_self': '0', 'lan_proxy_mode': 'disabled',
                   'bypass_cn_traffic': '0'}
        for key in ['lan_proxy_ipv4_ips', 'lan_proxy_ipv6_ips', 'lan_proxy_mac_addrs',
                    'lan_direct_ipv4_ips', 'lan_direct_ipv6_ips', 'lan_direct_mac_addrs',
                    'bypass_ipv4', 'bypass_ipv6']:
            control[key] = []
        status, result, saved = self.command('save_access', control=control)
        self.assertEqual(status, 0, result)
        self.assertEqual(result['apply'], 'firewall')
        for enabled, expected in [(True, 'start'), (False, 'stop')]:
            status, result, saved = self.command('set_enabled', enabled=enabled)
            self.assertEqual(status, 0, result)
            self.assertEqual(result, {'apply': 'none', 'lifecycle': expected})
