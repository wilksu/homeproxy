# Scheme A homepage and clean factory defaults

Implemented on `feat/sfo-rebrand`, following Stage 4 commit `4fb4b3b`.

The status bar stays above three mounted workspaces. Profiles is the initial tab, followed by Access Control and Core Environment. Each tab has an independent dirty badge; profile drafts, global drafts and page-leave guards survive switching tabs. Tab buttons expose linked tabpanels and support Left/Right/Home/End navigation.

Core Environment shows interception mode, IPv6 and egress interface first. Six advanced options live in a collapsed `details.sfo-advanced-core` within the same `sfo_core` JSONMap. Existing parse, dependency handling and test hooks remain intact. UDP timeout/session limits are blank with 300/0 placeholders and translated hints. Mobile labels stack above full-width fields.

Factory config now leaves interception interfaces, egress interface, UDP timeout and UDP session limit unspecified. Numeric validation accepts empty text or unsigned 32-bit integers, and rejects malformed, negative or overflowing values. Generator integration verifies a blank timeout becomes `300s` and blank/zero session limits become JSON `null`, accepted by sing-box 1.14.6.

## Validation

```sh
node --test tests/*.test.mjs
UCODE=/tmp/sfo-tools/bin/ucode SING_BOX=/tmp/sfo-tools/bin/sing-box python3 scripts/test-python.py
msgfmt --check-format -o /dev/null po/zh_Hans/sfo.po
msgfmt --check-format -o /dev/null po/templates/sfo.pot
```

- Node: **108 passed, zero failed/skipped**.
- Python: **176 passed, zero skipped**, 31.479s.
- Both translation format checks passed.
- All 23 tracked shell entry points passed syntax checks: 18 `sh -n`, five `bash -n` according to shebang.
- Authenticated Chromium verified three mounted workspaces, initial Profiles selection, six advanced rows, dirty draft retention, and successful saves with Advanced tuning closed. At 390px all three workspaces had body width 390px; labels stacked above full-width fields with no horizontal page overflow. No page errors.
- Chinese browser locale verified `分流策略`, `访问控制`, `核心环境`, `进阶调优` and the `保存访问控制` hint. No page errors.

Logs and screenshots are under ignored `.dev/scheme-a/`: `node-tests.log`, `python-tests.log`, `browser-results.log`, `browser-zh-results.log`, `desktop.png`, `mobile-profiles.png`, `mobile-core.png`, `mobile-zh.png`.

## Signed r4 packages

Built from the updated tracked source copied to `/tmp/sfo-scheme-a-source` in the existing native builder:

```sh
podman exec homeproxy-native-builder sh -c 'cd /tmp/sfo-scheme-a-source && PKG_VERSION=2026.12.12-r4 APK_SIGNING_KEY_FILE=/workspace/.dev/native-routing/build-key.pem bash .github/build-ipk.sh apk release && PKG_VERSION=2026.12.12-r4 APK_SIGNING_KEY_FILE=/workspace/.dev/native-routing/build-key.pem bash .github/build-ipk.sh apk release zh_Hans'
```

The existing local validation key signed both packages. `apk verify` returned `OK` before and after installation; `apk add` upgraded both from r3 to r4 without untrusted-install flags. Actual `apk adbdump` metadata retains the main-only `!luci-app-homeproxy` conflict and the `flock`, `libcap-bin`, `sing-box=1.14.6-r1` dependencies. Translation depends only on `luci-app-sfo`. The paired installed core remains 1.14.6-r1.

| Artifact under `.dev/scheme-a/` | SHA256 |
| --- | --- |
| `luci-app-sfo-2026.12.12-r4.apk` | `ff4e7ac7473f29db7d086bb8ff70e3a3eeb8ce54add0c9abe5acdc7004114a87` |
| `luci-i18n-sfo-zh-cn-2026.12.12-r4.apk` | `50dd30c9ed93460b53f5c1985cbe8cbda6257e4f9c1b37cee8b201d2082b4a96` |

## State left for review

<http://127.0.0.1:18080/cgi-bin/luci/admin/services/sfo/client>

The existing `homeproxy-native-validation` container still has no application bind mounts. Its previous SFO config was backed up privately under `/root/sfo-scheme-a-backup/`. Stopped the synthetic SFO service and Stage 4 subscription HTTP listener. Installed both signed r4 packages, copied `root/etc/config/sfo` to `/etc/config/sfo`, removed `.apk-new` and SFO savedeltas, cleared LuCI index/module caches, and restarted rpcd. Reapplied the exact factory file after browser save checks.

Final checks confirm:

- `/etc/config/sfo` matches repository factory content byte-for-byte, SHA256 `24c4c62f3050cef1614e1866f976ba26d48e4610e4044423a33a56c16dda7641`.
- Client and server disabled/stopped; active profile `preset_bypass_mainland_china`; exactly five factory profiles, all `main_node=nil`, `sniff=1`; empty node library.
- Blank egress/UDP overrides, no `listen_interfaces`, and no Stage 4 fixture profile, node, bypass address, or tuning values. `uci changes sfo` is empty and `sfo.apk-new` is absent.
- Installed JS, CSS and profile model hashes match repository files. No source overlays were used.
- Existing login credentials and LuCI's automatic language selection remain unchanged.
- `compose.override.yaml` is untouched/untracked, SHA256 `e89bf5233b0f3489868c3d1255f11388d880600b51ea990c86994bb8c5bd080a`. Private APKs, logs, backups and signing material are not staged.
