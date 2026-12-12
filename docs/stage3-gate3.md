# Stage 3 — Gate 3 audit

Stage 3 implements **SFO (Sing-box for OpenWrt)** on `feat/sfo-rebrand`, starting from approved Gate 2 commit `2419819`. It stops at Gate 3. No live package was installed, no application service was started/restarted, and Stage 4 has not begun.

## Changes

- Hardened `needsChinaResource()` with a null-target guard and a `try`/`catch` returning `false` for invalid preflight input, including malformed native JSON. Parsing occurs before resource/bypass decisions. Unit coverage checks unknown activation IDs, malformed JSON with bypass enabled and valid resource detection. A transaction test confirms invalid requests still receive structured stage errors when resources are absent.
- Renamed the package to `luci-app-sfo`, optional translation to `luci-i18n-sfo-zh-cn`, and title to `SFO (Sing-box for OpenWrt)`. Retained all nine required dependencies and `sing-box (=1.14.6-r1)` pairing through `SFO_CORE_PACKAGE_VERSION`. Standalone APK/IPK metadata also carries `flock`, `libcap-bin` and the HomeProxy conflict.
- Set `LUCI_NAME` explicitly, so translation names remain correct when the SDK checkout directory is `sfo-paired`. Scoped the application conflict through the LuCI package-default expansion; translations do not inherit it. A top-level `CONFLICTS` alone is insufficient because [LuCI's package template](https://raw.githubusercontent.com/immortalwrt/luci/openwrt-25.12/luci.mk) does not forward it and [OpenWrt package defaults](https://raw.githubusercontent.com/openwrt/openwrt/master/include/package-defaults.mk) reset it. Metadata-only checks exercised both the regression fixture and the fetched upstream LuCI/default definitions; no SDK build ran.
- Rebranded all production UCI names, script paths, service/RPC/ACL/menu identifiers, environment variables, nft prefixes, logs, frontend imports, DOM/CSS/storage names, dashboard tags/connector and translations. There are no runtime aliases to old identifiers and no migration code.
- Gave `sfo-fetch` its own GID **5568**, distinct from the former application's 5567. Both interception paths and the direct launcher read `/usr/share/sfo/fetch-gid`. Collision checks remain fail-closed; tests also confirm a leftover former fetch group does not prevent SFO initialization.
- Updated tests, development recipes and CI. Python CI now pins the official 1.14.6 archive and checksum; development assets use the corresponding musl archive checksum. These hashes were read from the [official 1.14.6 release asset metadata](https://api.github.com/repos/SagerNet/sing-box/releases/tags/v1.14.6). Updated source-overlay mounts include shared ucode, frontend policy modules, GID, factory config and resources. These recipes were not applied to the live container.
- Renamed the public key file to `release/sfo-apk.pem` without changing its contents. All **70** original copyright/SPDX notice lines remain intact, including upstream ImmortalWrt attribution. Historical audit records retain their actual names, paths, hashes and results under explicit archive notes; obsolete mixed installation notes were preserved in `docs/development-history.md`, and the current installation guide was rewritten for SFO.

## Main path and identifier changes

| Area | SFO ownership |
| --- | --- |
| Package/defaults | `luci-app-sfo`; `root/etc/config/sfo`; UCI package/section type `sfo` |
| Persistent data/scripts | `/etc/sfo/` |
| Service/runtime/capabilities | `/etc/init.d/sfo`; `/var/run/sfo/`; `/etc/capabilities/sfo.json` |
| Shared modules | `root/usr/share/ucode/sfo.uc`, `sfo_runtime.uc`, `sfo_certificates.uc` |
| RPC/ACL/menu | `luci.sfo`; `luci-app-sfo.json`; `admin/services/sfo` |
| LuCI assets | `resources/sfo.js`; `resources/sfo/`; `resources/view/sfo/` |
| Defaults hooks | `luci-sfo-firewall`; `luci-sfo-fetch-group` |
| Shared assets | `/usr/share/sfo/compat.json`, `fetch-gid`, `dashboard-connect.html` |
| Translations | `po/templates/sfo.pot`; `po/zh_Hans/sfo.po` |
| Shell/test environment | `SFO_*`, including `SFO_TEST_*` |
| Firewall/front-end prefixes | `sfo_*` and `sfo-*` |

The shared helper moved from the former scripts directory to `/usr/share/ucode/sfo.uc`; it is not duplicated in `/etc/sfo/scripts`. Compatibility metadata, binary SRS seeds, GPL license and public-key bytes are unchanged. Git may display heavily rewritten namespaced files as delete/add pairs; these have SFO replacements.

## Exact verification results

```sh
node --test tests/*.test.mjs
# 106 passed, 0 failed, 0 skipped

UCODE=/tmp/sfo-tools/bin/ucode SING_BOX=/tmp/sfo-tools/bin/sing-box python3 scripts/test-python.py
# 172 tests passed, 0 failed, 0 skipped (31.063 seconds)

msgfmt --check-format -o /dev/null po/zh_Hans/sfo.po
msgfmt --check-format -o /dev/null po/templates/sfo.pot
# Both passed

# All shell entry points, including init.d/sfo, uci-defaults/*,
# dev/rc.local and the companion core init script:
# sh -n: 19 POSIX shell files passed
# bash -n: 5 Bash scripts passed

git diff --cached --check
# Passed
```

Python used the existing isolated ucode/tools and verified **sing-box 1.14.6**, Go **1.26.11**, CGO disabled. The paired cached APK checksum remains `a992dfd7aec54f5a75c500d075284ec0367d5d557eb17c610653685e6a64b474`. No core compilation or installation occurred. Package-layout tests use fake packagers/translators and Make metadata expansion; they do not produce installable packages.

Native smoke ran in `homeproxy-native-validation`, using only `/tmp/sfo-stage3-native/root` as the SFO fixture filesystem, the existing `/tmp/sfo-stage1-core/usr/bin/sing-box`, and previously extracted flock/capsh libraries under `/tmp/sfo-stage2-tools`. Source paths were redirected only in temporary copies, with shared-module search paths passed explicitly:

```text
python3 /tmp/sfo3-prepare-native.py
podman cp /tmp/sfo-stage3-native homeproxy-native-validation:/tmp/
podman exec homeproxy-native-validation sh /tmp/sfo-stage3-native/smoke.sh

SFO uci-defaults twice, isolated firewall includes, and sfo-fetch GID: PASS
Native SFO preflight hardening: PASS
Native SFO catalog and RPC compilation: PASS
redirect_tproxy: generate + sing-box 1.14.6 check + utpl + nft -c: PASS (2 GID return rules)
tun: generate + sing-box 1.14.6 check + utpl + nft -c: PASS (1 output GID return rule)
No live SFO package/config/service installation: PASS
```

The defaults test uses native UCI and an offline `IPKG_INSTROOT`, preserves an unrelated firewall include, and verifies only `sfo_*` includes point into the temporary SFO runtime. `capsh` verifies primary GID 5568; no live `/etc/group` change occurs. RPC is compiled, not registered or invoked against a live service.

## Isolation audit and intentional old strings

```sh
rg -n -i 'homeproxy|HP_|hp[-_]' root/ htdocs/ Makefile po/ pairing.mk
# Makefile:25:CONFLICTS:=luci-app-homeproxy
```

All production paths and environment identifiers otherwise use SFO. Outside that production scope, intentional old strings are limited to conflict/negative tests, upstream/source repository URLs, attribution/non-migration documentation, historical audit records and the real archived development image tag. The GitHub repository and archived recovery image were not renamed or republished.

Live `/etc/config/homeproxy` remains unchanged:

```text
87bda310775d6921ed3c0d117484a972fc220df17c46f8d645ec3593b94e8939
```

`compose.override.yaml` remains untouched and untracked:

```text
e89bf5233b0f3489868c3d1255f11388d880600b51ea990c86994bb8c5bd080a
```

Gate 3 audit is pending. Real package build/install, offline cold start, complete browser UX and data-plane acceptance remain Stage 4 work after approval.
