#!/usr/bin/env python3
"""Single source for SDK recipes, standalone package metadata and CI."""
import json,pathlib,sys
root=pathlib.Path(__file__).resolve().parents[1]
data=json.loads((root/'root/usr/share/sfo/compat.json').read_text())
if len(sys.argv)==2:
 print(data[sys.argv[1]])
else:
 for name,key in [('SFO_CORE_VERSION','core_version'),('SFO_CORE_PACKAGE_VERSION','core_package_version'),('SFO_CORE_MIN_VERSION','core_min_version'),('SFO_CORE_MAX_VERSION','core_max_version'),('SFO_CORE_SHA256','core_source_sha256'),('SFO_DASHBOARD_COMMIT','dashboard_commit'),('SFO_DASHBOARD_SHA256','dashboard_sha256'),('SFO_DASHBOARD_PACKAGE_VERSION','dashboard_package_version')]: print(f'{name}:={data[key]}')
 print('SFO_CORE_RELEASE:='+data['core_package_version'].split('-r')[-1])
