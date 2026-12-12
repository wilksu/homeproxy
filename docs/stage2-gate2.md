# Stage 2 — Gate 2 review

> Archived pre-SFO audit record. Names, paths, hashes and test results below describe that historical HomeProxy build, not the current SFO package. Current paths and isolation requirements are documented in [Stage 3](stage3-gate3.md).

Stage 2 is complete on `feat/sfo-rebrand`, based on Gate 1 commit `e48da32`. Production package names, UCI, paths, RPC and UI remain `homeproxy`. Stage 3 has not started; Gate 2 approval is pending.

## Resulting behavior

- Subscription removal protects the newest active profile's node closure and surviving groups/detours, including cross-source dependencies. Same-source filtering cannot remove a surviving group's member. Inactive profiles retain exact dangling `main_node` / `cfg-…-out` IDs without fallback. Manual node deletion lists affected inactive profiles for confirmation.
- Inactive profile saves validate shape, internal DNS/rule-set/HTTP-client tags and resolver cycles (including HTTP-client resolver dependencies). Active saves, activation and generation additionally validate node liveness, groups/detours and node DNS resolvers against the target policy. Implicit `default-dns` used by node resolution strategy is checked too.
- Client warnings, policy tables/details and outbound editors highlight missing nodes in red with English/Chinese messages. Missing selections remain editable. Independent save replies preserve unrelated mounted drafts and their expected revisions.
- `fetch.lock` covers sandboxed network/parse/decompile work only. After releasing it, writers acquire `service.lock` then `commit.lock`; both use `flock -w 5`. Commit validates and atomically replaces the latest config, releases `commit.lock`, then activates under `service.lock`. Explicit guards reject reversed lock order; lock files remain persistent so process exit releases locks safely.
- Core commits touch the nine global options, access commits touch `control`, profile commits touch one profile plus `active_policy` on activation, and subscription commits merge node/subscription-state differences. Overlapping subscription edits reject the fetched result. Recovery reverses only the applied diff and preserves unrelated edits; a conflicting rollback retains its recovery copy.
- Revisions are semantic and independent: `core`, `control`, `active`, `nodes`, `subscription`, `profile:<id>`. Unrelated pending UCI sections do not block operations. Activation uses a committed snapshot and a temporary shell package alias, keeping unrelated savedeltas out of a restart without changing the UCI directory seen by dnsmasq/cron.
- Direct subscription fetch never stops the proxy. Curl runs with primary GID `5567` through `capsh`; the `homeproxy-fetch` group is initialized idempotently and collisions fail. `meta skgid 5567 return` precedes interception in both output paths. Changed nodes restart only the client, preserving server and stopped-instance state; resource changes additionally update access rules when early China-IP bypass uses them.
- `Makefile` declares `+flock` and `+libcap-bin`: the native container's BusyBox flock lacks the required timed wait; the full flock package and capsh were verified from extracted OpenWrt packages under `/tmp`.

## Exact validation results

```sh
node --test tests/*.test.mjs
# 106 passed, 0 failed, 0 skipped

UCODE=/tmp/sfo-tools/bin/ucode SING_BOX=/tmp/sfo-tools/bin/sing-box python3 scripts/test-python.py
# 167 tests passed, 0 failed, 0 skipped (31.091 seconds)

msgfmt --check-format -o /tmp/sfo2-homeproxy.mo po/zh_Hans/homeproxy.po
msgfmt --check-format -o /tmp/sfo2-homeproxy-template.mo po/templates/homeproxy.pot
# Both passed

# sh -n over root/etc/homeproxy/scripts/*.sh, root/etc/init.d/homeproxy,
# and every root/etc/uci-defaults/* entry: 13 files passed

git diff --check
# Passed
```

Backend tests use the dev container's ucode/modules copied into `/tmp` and verified sing-box **1.14.6**, Go **1.26.11**, CGO disabled. The cached core package SHA-256 matches `a992dfd7aec54f5a75c500d075284ec0367d5d557eb17c610653685e6a64b474`. Test fixtures run real shell, ucode, flock and candidate core checks, with JSON UCI plus controlled network/service adapters; no production test flags were added. Concurrency cases cover blocked fetch with client reads and core/access/profile saves, unrelated concurrent saves, same-target conflicts, newest active-profile protection, five-second lock timeouts and release after process termination.

Native checks ran in `homeproxy-native-validation` with sources/config/resources/outputs under `/tmp/sfo-stage2-native`, the extracted 1.14.6 core at `/tmp/sfo-stage1-core/usr/bin/sing-box`, and extracted flock/capsh/libcap under `/tmp/sfo-stage2-tools`. The native scripts used real UCI and digest modules:

```text
sh /tmp/sfo-stage2-native/check-native.sh
  Inactive dangling-profile transaction using native UCI: PASS
  redirect_tproxy: sing-box check + utpl + nft -c: PASS (two GID return rules)
  tun: sing-box check + utpl + nft -c: PASS (one output GID return rule; no Redirect chain)
  Offline group initialization twice: PASS (one homeproxy-fetch entry)
  capsh GID=5567 + real curl against local uhttpd: PASS
sh /tmp/sfo-stage2-native/pin-check.sh
  Native target-scoped pending checks: PASS
  Committed shell config loads without leaking the alternate UCI directory: PASS
```

The group fixture uses an offline `IPKG_INSTROOT`; no live `/etc/group` changes or package installation occurred. Live `/etc/config/homeproxy` SHA-256 remains `87bda310775d6921ed3c0d117484a972fc220df17c46f8d645ec3593b94e8939`. `compose.override.yaml` remains untracked and unchanged (`e89bf5233b0f3489868c3d1255f11388d880600b51ea990c86994bb8c5bd080a`).

Full package build/install, physical/router data-plane testing and full browser UX acceptance remain Stage 4 work. Gate 2 evidence establishes native syntax, UCI behavior, GID execution and isolated transaction semantics; it does not claim those later acceptance checks.

## Files

No files were deleted in Stage 2. `A` means added; `M` means modified.

- `M` `Makefile`
- `M` `docs/native-profiles.md`
- `M` `docs/node-references.md`
- `A` `docs/stage2-gate2.md`
- `M` `docs/subscription-lifecycle.md`
- `M` `docs/testing.md`
- `M` `htdocs/luci-static/resources/homeproxy/policy_draft.js`
- `M` `htdocs/luci-static/resources/homeproxy/policy_editor.js`
- `M` `htdocs/luci-static/resources/homeproxy/policy_tables.js`
- `M` `htdocs/luci-static/resources/homeproxy/profile_store.js`
- `M` `htdocs/luci-static/resources/view/homeproxy/client.css`
- `M` `htdocs/luci-static/resources/view/homeproxy/client.js`
- `M` `htdocs/luci-static/resources/view/homeproxy/node.js`
- `M` `po/templates/homeproxy.pot`
- `M` `po/zh_Hans/homeproxy.po`
- `M` `root/etc/homeproxy/scripts/client_rpc.uc`
- `M` `root/etc/homeproxy/scripts/client_transaction.sh`
- `A` `root/etc/homeproxy/scripts/config_patch.uc`
- `A` `root/etc/homeproxy/scripts/config_rollback.uc`
- `A` `root/etc/homeproxy/scripts/config_state.uc`
- `A` `root/etc/homeproxy/scripts/direct_fetch.sh`
- `M` `root/etc/homeproxy/scripts/ensure_resources.sh`
- `M` `root/etc/homeproxy/scripts/firewall_post.ut`
- `M` `root/etc/homeproxy/scripts/firewall_pre.uc`
- `M` `root/etc/homeproxy/scripts/generate_client.uc`
- `M` `root/etc/homeproxy/scripts/policy.uc`
- `M` `root/etc/homeproxy/scripts/prepare.sh`
- `M` `root/etc/homeproxy/scripts/profile_command.uc`
- `M` `root/etc/homeproxy/scripts/profile_model.uc`
- `M` `root/etc/homeproxy/scripts/subscription-transaction.sh`
- `A` `root/etc/homeproxy/scripts/subscription_merge.uc`
- `A` `root/etc/homeproxy/scripts/transaction_common.sh`
- `M` `root/etc/homeproxy/scripts/update_resources.sh`
- `M` `root/etc/homeproxy/scripts/update_subscriptions.uc`
- `M` `root/etc/init.d/homeproxy`
- `A` `root/etc/uci-defaults/luci-homeproxy-fetch-group`
- `A` `root/usr/share/homeproxy/fetch-gid`
- `A` `tests/dangling-nodes.test.mjs`
- `M` `tests/native-policy.test.mjs`
- `M` `tests/node-references.test.mjs`
- `M` `tests/profile-store.test.mjs`
- `A` `tests/support/digest.uc`
- `M` `tests/support/luci-form.mjs`
- `M` `tests/support/node-view.mjs`
- `A` `tests/support/transactions.py`
- `M` `tests/support/ubus.uc`
- `M` `tests/support/uci.uc`
- `M` `tests/test_client_transaction.py`
- `M` `tests/test_core_restart.py`
- `A` `tests/test_fetch_bypass.py`
- `M` `tests/test_generator.py`
- `M` `tests/test_instance_selection.py`
- `M` `tests/test_resources.py`
- `M` `tests/test_subscription_fetch.py`
- `M` `tests/test_subscription_integrity.py`
- `M` `tests/test_subscription_references.py`
- `M` `tests/test_subscription_transaction.py`
- `A` `tests/test_transaction_concurrency.py`
- `A` `tests/unit/test_config_state.py`
- `M` `tests/unit/test_profile_command.py`
- `M` `tests/unit/test_profile_model.py`
