# SFO development and installation

SFO means **Sing-box for OpenWrt**. The application is `luci-app-sfo`, the optional Chinese translation is `luci-i18n-sfo-zh-cn`, and the RPC object is `luci.sfo`. SFO is co-installable with `luci-app-homeproxy` (no package conflict) and owns only SFO configuration, data, runtime paths and firewall includes. At runtime, SFO checks both procd `ubus` state and live `/proc` HomeProxy core processes to block starting SFO while HomeProxy is active, and idle SFO stop/uninstall leaves any running HomeProxy dataplane untouched; this protection is one-way unless HomeProxy adds the corresponding check, so operators must not start HomeProxy while SFO is running. SFO does not import or migrate an existing HomeProxy configuration.

## Package ownership

- `/etc/config/sfo`: complete factory multi-profile configuration.
- `/etc/sfo`: scripts, seeds, API secret, certificates, Tailscale state and core cache.
- `/var/run/sfo`: root-owned (`0755`) runtime directory for locks, candidates, generated configs, firewall inputs and logs, with root-only ownership state (`0700`) under `/var/run/sfo/state` and minimal per-file `sing-box` ownership on core configs and logs.
- `/usr/share/sfo`: compatibility metadata, fetch GID and dashboard connector.
- `/usr/share/ucode/sfo.uc`, `sfo_runtime.uc`, `sfo_certificates.uc`: shared backend modules.
- `/etc/init.d/sfo`, `luci.sfo`, LuCI `admin/services/sfo`: service, RPC and page entry points.

Core/package versions and Go toolchain come from `root/usr/share/sfo/compat.json` through `scripts/pairing.py` and `pairing.mk`. The paired core build is sing-box **1.14.6-r1**, while application packages accept any compatible sing-box in **`>=1.14.0` and `<1.15.0`**. Dependencies include curl, flock with timed waits, capsh (`libcap-bin`), OpenSSL, dig (`bind-dig`), firewall4, nft TProxy and ucode digest.

## Local verification

```sh
node --test tests/*.test.mjs
UCODE=/path/to/ucode SING_BOX=/path/to/sing-box python3 scripts/test-python.py
msgfmt --check-format -o /dev/null po/zh_Hans/sfo.po
msgfmt --check-format -o /dev/null po/templates/sfo.pot
```

Python refuses missing prerequisites, empty selections and skipped tests. Fixtures use temporary directories and local network endpoints. Keep live configuration and pre-existing `compose.override.yaml` untouched. Native UCI, utpl, nft and group-default smoke tests must also use an isolated `/tmp` tree; see the [Stage 3 report](stage3-gate3.md).

## CI and installation boundary

`.github/build-ipk.sh` stages application and translation payloads separately for APK and IPK, with the `sing-box` `>=1.14.0` / `<1.15.0` dependency range and co-installable package metadata. `scripts/build-sdk.sh` uses a disposable SDK for the paired packages. Workflows use SFO names, source paths and public-key filename; upstream source URLs and public-key contents retain their provenance. Package metadata tests use fake packagers and do not create installable packages.

Stage 3 ends at Gate 3 audit. Real package builds/installation, offline cold start and full browser/data-plane regression are Stage 4 acceptance work. No live package installation is authorized before Gate 3. Existing development images are historical recovery artifacts; updating a source-overlay recipe does not mean that recipe has been run against the live validation container.

## Runtime behavior

The [native profile model](native-profiles.md) defines nine global core options and per-profile sniffing. Core, access and profile saves have separate revisions and target-scoped commits. Slow subscription and resource downloads hold only `fetch.lock`; service/commit locks follow after release. Direct subscription curl uses the verified `sfo-fetch` group (GID 5568, independent of the earlier application's fetch group) and GID bypass in both output interception paths, without stopping the proxy.

Inactive profiles preserve missing external node IDs and show red rebinding warnings. Active saves, activation and startup strictly validate nodes, groups/detours and node DNS resolvers. Unrelated pending UCI edits stay outside committed runtime snapshots. This is ordinary transactional validation, not a legacy migration facility.

[Archived development notes](development-history.md) retain previous HomeProxy versions, paths and historical test counts.
