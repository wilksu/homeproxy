#!/usr/bin/env python3
"""Verify bundled SRS snapshots or refresh them from pinned upstream commits."""
import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
RESOURCES = ROOT / 'root/etc/homeproxy/resources'
MANIFEST = RESOURCES / 'seeds.json'
FILES = {'cn.srs', 'geosite-gfw.srs', 'geosite-geolocation-cn.srs'}


def verify(directory=None):
    directory = directory or RESOURCES
    manifest = json.loads((directory / 'seeds.json').read_text())
    entries = manifest['resources']
    if manifest['version'] != 1 or {e['file'] for e in entries} != FILES or len(entries) != len(FILES):
        raise ValueError('Unexpected rule seed catalog')
    if {p.name for p in directory.iterdir()} != FILES | {'seeds.json'}:
        raise ValueError('Unexpected bundled resources; legacy lists must not be packaged')
    for entry in entries:
        data = (directory / entry['file']).read_bytes()
        if data[:3] != b'SRS' or len(data) != entry['bytes'] or hashlib.sha256(data).hexdigest() != entry['sha256']:
            raise ValueError('Missing or corrupt seed: ' + entry['file'])
    return manifest


def fetch(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'HomeProxy-rule-seeds'})
    with urllib.request.urlopen(request, timeout=45) as response:
        data = response.read(16 * 1024 * 1024 + 1)
    if len(data) > 16 * 1024 * 1024:
        raise ValueError('Rule seed exceeds 16 MiB')
    return data


def update(core):
    manifest = verify()
    expected = json.loads((ROOT / 'root/usr/share/homeproxy/compat.json').read_text())['core_version']
    version = subprocess.check_output([core, 'version'], text=True).splitlines()[0]
    if version != 'sing-box version ' + expected and not version.startswith('sing-box version ' + expected + '+'):
        raise ValueError('Use the paired sing-box ' + expected + ' to validate snapshots')
    with tempfile.TemporaryDirectory(prefix='.rule-seeds-', dir=RESOURCES.parent) as tmp:
        staged = Path(tmp)
        commits = {}
        for entry in manifest['resources']:
            repo, ref = entry['repository'], entry['ref']
            key = repo + '/' + ref
            if key not in commits:
                commits[key] = json.loads(fetch(f'https://api.github.com/repos/{repo}/commits/{ref}'))['sha']
            commit = commits[key]
            if not re.fullmatch(r'[a-f0-9]{40}', commit):
                raise ValueError('Invalid upstream commit')
            data = fetch(f'https://raw.githubusercontent.com/{repo}/{commit}/{entry["source_file"]}')
            candidate = staged / entry['file']
            candidate.write_bytes(data)
            decoded = staged / 'decoded.json'
            subprocess.run([core, 'rule-set', 'decompile', '--output', str(decoded), str(candidate)], check=True, capture_output=True)
            rules = json.loads(decoded.read_text())['rules']
            if not rules:
                raise ValueError('Empty rule seed: ' + entry['file'])
            if entry['file'] == 'cn.srs':
                if any(set(rule) != {'ip_cidr'} for rule in rules):
                    raise ValueError('The shared IP snapshot must contain only IP CIDRs')
                families = {ipaddress.ip_network(cidr, strict=False).version for rule in rules
                            for cidr in ([rule['ip_cidr']] if isinstance(rule['ip_cidr'], str) else rule['ip_cidr'])}
                if families != {4, 6}:
                    raise ValueError('The shared IP snapshot must include IPv4 and IPv6')
            else:
                def contains_domain(rule):
                    return any(key in rule for key in ['domain', 'domain_suffix', 'domain_keyword', 'domain_regex']) or any(contains_domain(child) for child in rule.get('rules', []))
                if not any(contains_domain(rule) for rule in rules):
                    raise ValueError('Domain snapshots must contain domain matchers')
            decoded.unlink()
            entry.update(commit=commit, sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
        (staged / 'seeds.json').write_text(json.dumps(manifest, indent=2) + '\n')
        verify(staged)
        # Validate the complete batch before publishing any file; packaging checks every hash.
        for filename in sorted(FILES):
            os.replace(staged / filename, RESOURCES / filename)
        os.replace(staged / 'seeds.json', MANIFEST)
    print('Refreshed and validated three bundled binary rule snapshots')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['verify', 'update'])
    parser.add_argument('--sing-box', default=os.environ.get('SING_BOX', 'sing-box'))
    args = parser.parse_args()
    if args.action == 'update':
        update(args.sing_box)
    else:
        verify()
        print('Verified shared China IP and two native domain SRS snapshots')
