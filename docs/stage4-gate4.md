# Stage 4 / Gate 4 evidence

Completed on `feat/sfo-rebrand`, based on Gate 3 commit `8781ab1`, on 2026-12-12. Signed APKs are installed in `homeproxy-native-validation`; SFO is enabled and its sing-box 1.14.6 client is running. No release was published. Local artifacts, private backups, credentials and signing keys remain under ignored `.dev/`.

## Changes shipped

- `.github/build-ipk.sh` and `scripts/build-core-package.sh`: pass `apk mkpkg --xattrs=no`. A real build exposed host SELinux labels in the first APK payload; the final packages exclude those labels. Packaging tests require the flag.
- `root/etc/sfo/scripts/update_resources.sh`: invoke the transaction using `/bin/sh`, matching other callers. The transaction is mode 0644; directly executing it failed. A new maintenance test exercises that exact mode and verifies all three delegation flags.
- No flock resolver change was necessary: installing OpenWrt's `flock` correctly registered `/usr/bin/flock -> /usr/bin/util-linux-flock`, and the installed command passed the explicit `-w 5` probe and live timeout tests.

## Regression

Exact final commands:

```sh
node --test tests/*.test.mjs
UCODE=/tmp/sfo-tools/bin/ucode SING_BOX=/tmp/sfo-tools/bin/sing-box python3 scripts/test-python.py
msgfmt --check-format -o /dev/null po/zh_Hans/sfo.po
msgfmt --check-format -o /dev/null po/templates/sfo.pot
git diff --check
```

Results: **106 Node tests passed, 0 failed, 0 skipped**; **173 Python tests passed, 0 skipped** (`Ran 173 tests in 31.244s`, `OK`). Both catalogs and whitespace checks passed. The initial baseline also passed: 106 Node / 172 Python; the additional Python test covers manual resource delegation.

Shell syntax passed for all 23 tracked shell entry points, including `root/etc/init.d/sfo` and both `root/etc/uci-defaults/*`: 18 with `sh -n`, five Bash scripts with `bash -n`. Selection used `git ls-files`, including every `.sh`, init script and defaults hook, and the file's Bash shebang when present.

Full final logs: `.dev/stage4/node-final.log`, `.dev/stage4/python-final.log`.

## Signed packages and metadata

The existing `homeproxy-native-builder` is Alpine 3.23.3 with the checkout mounted at `/workspace`. Available native tools were apk-tools **3.0.3-r1**, Bash **5.3.3**, Python **3.12.16**, and compiled `/usr/local/bin/po2lmo`. The all-architecture LuCI packages were built with the repository's standalone APK builder; no SDK cross-build was used. The paired native core was reused from the previously built, signed 1.14.6 cache and verified, rather than rebuilt.

The source snapshot at `/tmp/sfo4-source` in that builder included the final Stage 4 edits. Build commands:

```sh
podman exec homeproxy-native-builder sh -c 'cd /tmp/sfo4-source && PKG_VERSION=2026.12.12-r3 APK_SIGNING_KEY_FILE=/workspace/.dev/native-routing/build-key.pem bash .github/build-ipk.sh apk release && PKG_VERSION=2026.12.12-r3 APK_SIGNING_KEY_FILE=/workspace/.dev/native-routing/build-key.pem bash .github/build-ipk.sh apk release zh_Hans'
podman cp homeproxy-native-builder:/tmp/sfo4-source/.github/luci-app-sfo-2026.12.12-r3.apk .dev/stage4/
podman cp homeproxy-native-builder:/tmp/sfo4-source/.github/luci-i18n-sfo-zh-cn-2026.12.12-r3.apk .dev/stage4/
```

Final artifacts and SHA256:

| Path under `.dev/stage4/` | SHA256 |
| --- | --- |
| `luci-app-sfo-2026.12.12-r3.apk` | `23dc66382d86120cb219f217a2a9569969c340886a7026335dc0207cd92780a8` |
| `luci-i18n-sfo-zh-cn-2026.12.12-r3.apk` | `0ba0fe06e548a760ca148b32a22d4d493494c574ed1c3c380c7f80d6f0a61519` |
| `sing-box-1.14.6-r1-x86_64.apk` | `a992dfd7aec54f5a75c500d075284ec0367d5d557eb17c610653685e6a64b474` |

Core source: `.dev/validate-sing-box-1.14.6.JlgcSd/artifacts-go1.26.11/sing-box-1.14.6-r1-x86_64.apk`. `pairing.mk`, `packages/sing-box/Makefile` and installed `compat.json` agree on 1.14.6-r1 / Go 1.26.11. Installed binary reports `sing-box version 1.14.6`.

Metadata was read with `apk adbdump`; complete output is in `app-metadata-r3.txt`, `translation-metadata-r3.txt` and `core-metadata.txt` under `.dev/stage4/`. Main and translation are `noarch`; core is `x86_64`.

```text
luci-app-sfo depends:
  bind-dig curl firewall4 flock kmod-nft-tproxy libc libcap-bin
  !luci-app-homeproxy openssl-util sing-box=1.14.6-r1 ucode-mod-digest
luci-i18n-sfo-zh-cn depends:
  luci-app-sfo
```

APK's `!luci-app-homeproxy` dependency encodes the conflict, and appears only on the main application. The translation has no legacy-package conflict. The cached core retains its original upstream build metadata/attribution.

Main and translation use the existing **local validation signing key**, with public key `.dev/stage4/sfo-validation.pem` (SHA256 `d32e34a9c6d2a70f2424155f6fb8945c6da8a6fdc67c4681ffee2afeeb46e506`). The cached core verifies with `release/sfo-apk.pem` (SHA256 `2eddcaeba6f01e76f6c1b5b38e0e152853aa2f977259d37dcec0724cc37b39ff`). Both public keys were installed in the validation container's `/etc/apk/keys/`; no untrusted-install flag was used. `apk verify` returned `OK` for all three final APKs.

## Clean installation and container setup

Before mutation, inspected `podman inspect homeproxy-native-validation` and `compose.override.yaml`. Original image was `homeproxy-baseline:25.12.0-sb1.14.0-20260909`. Its only bind was the read-only boot helper at `/opt/homeproxy-dev/container-entrypoint.sh`; there were no application overlays. Private backup: `.dev/stage4/container-before.json` and `.dev/stage4/container-before-config.tar.gz`.

Legacy removal and dependency installation:

```sh
/etc/init.d/homeproxy stop
/etc/init.d/homeproxy disable
apk del luci-i18n-homeproxy-zh-cn luci-app-homeproxy
apk add flock libcap-bin
/usr/bin/flock -w 5 /tmp/sfo4-probe.lock true
```

All succeeded. Removed the legacy firewall includes, renamed the development dashboard allow rule to `sfo_dev_dashboard`, and retained old configuration/data privately in `/root/sfo4-legacy-backup/`. There is no active `/etc/config/homeproxy`, `/etc/init.d/homeproxy`, `/etc/homeproxy`, old view directory or old RPC object file. Legacy package removal auto-purged several dependencies; signed SFO installation restored its declared dependencies through APK.

Copied APKs with `podman cp`, then ran inside the container:

```sh
apk verify /tmp/sfo4-install/*.apk
apk add /tmp/sfo4-install/*.apk
# Final package revision, preserving the acceptance fixtures:
apk verify /tmp/luci-app-sfo-2026.12.12-r3.apk /tmp/luci-i18n-sfo-zh-cn-2026.12.12-r3.apk
apk add /tmp/luci-app-sfo-2026.12.12-r3.apk /tmp/luci-i18n-sfo-zh-cn-2026.12.12-r3.apk
apk verify /tmp/sing-box-1.14.6-r1-x86_64.apk
```

The first clean installation used r2, followed by the final signed r3 upgrade containing the resource-launch fix. APK preserved the configured SFO file and wrote factory defaults to `/etc/config/sfo.apk-new`. Installed versions: SFO and translation **2026.12.12-r3**, sing-box **1.14.6-r1**, flock **2.41.5-r1**, libcap-bin **2.69-r1**.

Actual TUN testing required recreating the container with host device access. Rootless `mknod` failed, and the original container lacked a usable device. The installed rootfs was exported/imported because `podman commit` rejected the old image's gzip layer metadata:

```sh
podman export -o .dev/stage4/installed-rootfs.tar homeproxy-native-validation
podman import --change 'ENTRYPOINT ["/sbin/init"]' --change 'ENV PATH=/usr/sbin:/usr/bin:/sbin:/bin' .dev/stage4/installed-rootfs.tar localhost/sfo-stage4-installed:before-tun
# Stop and rename the old installed instance to sfo-gate4-before-tun.
podman run -d --name homeproxy-native-validation \
  --network homeproxy-dev_default --ip 10.253.248.3 \
  --cap-add NET_ADMIN --security-opt label=disable --device /dev/net/tun \
  -p 127.0.0.1:18080:80 --entrypoint /sbin/init \
  localhost/sfo-stage4-installed:before-tun
```

Final container ID starts `d06079869cd9`, gateway `10.253.248.1`, **no bind mounts** (`Mounts=[]`). Added `ip-full` **6.18.0-r2** to the validation container for native TUN inspection. `/dev/net/tun` is character device 10:200; `ip tuntap add mode tun name sfotunprobe` followed by `ip link del sfotunprobe` succeeded. The old installed instance remains stopped as a rollback snapshot. No unrelated container service was changed.

Actual post-install defaults ran and were consumed: `luci-sfo-fetch-group`, `luci-sfo-firewall`, and the language hook. `/etc/group` contains `sfo-fetch:x:5568:`; LuCI registered Simplified Chinese. Captured pristine defaults in `.dev/stage4/factory-config-sfo`: all five factory profiles, active `preset_bypass_mainland_china`, nine global core options, per-profile `sniff=1`, `main_node=nil`, and no legacy single-policy/routing/migration/schema artifacts. Fixtures were added after this capture.

## Runtime acceptance

Offline cold start used the bundled China IP SRS and domain seed `initial_path` files, initially without a generated resource cache. A temporary nft output guard rejected non-loopback core-marked traffic. With a deliberately closed loopback SOCKS fixture, the built-in bypass profile started in **0.04s**, PID **33976**, and published the bundled China IP resource version `b48e3d8ead25ac829a5afd3380f314662abb0de8ab0643be7e86facc97e3071b`. A background remote refresh was attempted and refused by the local fixture; it did not prevent startup or download an external rule. The guard was subsequently removed. Evidence: `cold-start-first.log`, `cold-start-state.log`.

Live native RPC checks were run with `.dev/stage4/runtime-check.py` and `.dev/stage4/runtime-lifecycle.py` (fixture-only host harnesses). The latter was repeated against installed r3; final output is `runtime-lifecycle-final.log`:

| Check | Observed result |
| --- | --- |
| Global/profile separation | All nine globals unchanged across `preset_global` (`sniff=0`, PID 35453) and `preset_bypass_mainland_china` (`sniff=1`, PID 35659); generated sniff actions matched. |
| Core-only save | Changed core PID while a marker inside the live nft chain survived, proving fw4 was not reloaded. |
| Access-only save | Bypass set changed; marker inside `mangle_output` disappeared after fw4 reload; client PID **35859 -> 35859**. |
| Slow direct subscription fetch | Native curl primary GID **5568**; no client stop during fetch. Core/access/inactive-profile saves completed in **2.404s** while fetch remained blocked. A second fetch was rejected immediately. |
| Dangling inactive node | Removed ID `n0051edcc326f9118ee465a83612aba3e` retained exactly in inactive profile `main_node` and native `cfg-…-out`; activation returned `Referenced node is missing: n0051edcc326f9118ee465a83612aba3e`. |
| Independent revisions | Access request captured before the node-library commit succeeded afterward. Concurrent core/access requests from one snapshot both succeeded: UDP timeout 302 and bypass `198.51.100.26/32`. |
| `commit.lock` contention | Timed out in **5.355s**; config SHA256 and client PID unchanged. |
| `service.lock` contention | Timed out in **5.307s**; config SHA256 and client PID unchanged. |
| Redirect live GID bypass | Production `meta skgid 5568 return` present in both `sfo_output_redir` and `mangle_output`; adjacent probe counters recorded **1 / 12 packets**. |
| TUN live GID bypass | Actual `singtun0` created; production `mangle_output` return present; probe recorded **12 packets**. Direct no-change subscription update kept client PID **99291 -> 99291**. |

Subscription fixture: local uhttpd `127.0.0.1:15903/cgi-bin/feed.cgi`, initially `socks://192.0.2.8:1080#retired`, refreshed to `socks://192.0.2.9:1080#current`. Direct update used `update_via_proxy=0` and `/bin/sh /etc/sfo/scripts/subscription-transaction.sh`. Changed subscription data performs its validated core-only refresh after commit; the full service was never stopped for fetching and node-only commits did not reload fw4. Probe rules were removed by subsequent normal firewall application.

Final explicit installed-native checks:

```sh
podman exec homeproxy-native-validation sh /tmp/sfo4-native-mode-check.sh
podman exec homeproxy-native-validation sh -c 'sing-box check -c /var/run/sfo/sing-box-c.json && fw4 print >/tmp/sfo4-final-fw4.nft && nft -c -f /tmp/sfo4-final-fw4.nft && /usr/bin/flock -w 5 /tmp/sfo4-final-flock.lock true'
```

The mode-check script copies committed UCI into a unique `/tmp/sfo4-acceptance.*` directory, changes only that copy's mode, sets `SFO_UCI_CONF_DIR`, `SFO_UCI_SAVE_DIR`, `SFO_OUTPUT_DIR`, generates the client, runs `sing-box check`, renders installed `firewall_post.ut` with `utpl -S`, and wraps it in a temporary table for `nft -c -f`. Output:

```text
redirect_tproxy: sing-box check + utpl + nft -c PASS, GID returns=2
tun: sing-box check + utpl + nft -c PASS, GID returns=1
Installed uci-defaults consumed; fetch group 5568 PASS
```

Native fw4 emitted nonfatal warnings for the host's unsupported fullcone probe and unused forward/input include files in the tested client-only modes. Both explicit nft checks and live applications succeeded. This is a container acceptance run with synthetic nodes, not an external proxy throughput test.

## State left for browser audit

- URL: <http://127.0.0.1:18080/cgi-bin/luci/admin/services/sfo/client>. Existing local root credentials remain unchanged; no credentials appear in this report.
- Active/enabled `profile_custom` (“Custom policy”), direct policy, `sniff=1`, sing-box **1.14.6**, PID **100103**, server disabled. Boot links `S99sfo` / `K10sfo` exist. `uci changes sfo` is empty.
- Global mode restored to `redirect_tproxy`, IPv6 enabled, interface `eth0`, log `warn`, stack `system`, address-dependent UDP mapping/filtering, timeout 302, max 2048. Runtime config, profile snapshot, firewall includes, logs and all three persistent lock files exist under `/var/run/sfo/`.
- Inactive `profile_missing_fixture`, label “Stage 4 - Missing node, rebind required”, keeps the exact missing ID above in both references, `sniff=0`. Select it in the profile workspace to inspect the warning while the active direct profile continues running. The local subscription fixture remains reachable and serves the current node.
- Authenticated HTTP returned **200**. An isolated Chromium/Playwright run loaded the page, selected the inactive fixture, confirmed **Running**, the explicit missing-node message, one red main-node field (`rgb(246, 43, 18)`), and **zero page errors**. Screenshot: `.dev/stage4/browser-inactive-missing.png`; structured evidence: `.dev/stage4/browser-results.json`. The temporary browser container was removed.
- `compose.override.yaml` remains untracked and byte-for-byte unchanged, SHA256 `e89bf5233b0f3489868c3d1255f11388d880600b51ea990c86994bb8c5bd080a`. Application files come from installed signed packages, with no source overlays. Private artifacts and backups were not staged.
