# Stage 1 — Gate 1 review

> Archived pre-SFO audit record. Names, paths, hashes and test results below describe that historical HomeProxy build, not the current SFO package. Current paths and isolation requirements are documented in [Stage 3](stage3-gate3.md).

Branch: `feat/sfo-rebrand`, starting at `30d077b`.

Baseline cherry-picks: `ddb4745` → `3932483`, `818a3d5` → `e33c5f1` (both clean). Compatibility metadata pins sing-box 1.14.6 and Go 1.26.11.

## Delivered behavior

- Nine global environment options live in `config`; profiles retain policy parameters and a plain, validated `sniff` option. No per-profile `core` blob or virtual legacy UCI sections.
- Factory defaults contain all four presets plus `profile_custom`, with `preset_bypass_mainland_china` active and every `main_node='nil'`.
- `save_core` runs through the existing write-authorized `client_update` RPC. Its operation whitelist is explicit; existing RPCD/ACL entries cover the operation.
- Apply decisions are exactly `none`, `firewall`, `core`, `core_and_firewall`. Power transitions are separate. Only interception mode, IPv6 support or active FakeIP range changes select `core_and_firewall`.
- Core-only validation/restart never enters firewall checks or `fw4`; procd replaces only `sing-box-c` using `add`, preserving other instances. Rollback uses the same scope.
- The status bar precedes independent core environment, access control and profile cards. Each card has its own save button and dirty state. Core/profile/access drafts survive other saves; profile-switch and page-leave guards preserve unsaved work. Six policy tabs, creation/copy/deletion and native import/export/undo remain available.
- English templates, Simplified Chinese translations and model/testing/install documentation reflect the new ownership. Translation validation also fixed two existing invalid Unicode escapes and a duplicate message.
- Deleted the migration executable, migration defaults hook and migration tests. Development entry points no longer invoke migration. Makefile and prepare/init scripts contain no migration invocation.

## Validation

```sh
node --test tests/*.test.mjs
# 99 tests: 99 passed, 0 failed, 0 skipped

UCODE=/tmp/sfo-tools/bin/ucode SING_BOX=/tmp/sfo-tools/bin/sing-box python3 scripts/test-python.py
# 142 tests: all passed, 0 failed, 0 skipped

msgfmt --check-format -o /tmp/sfo-zh.mo po/zh_Hans/homeproxy.po
msgfmt --check-format -o /tmp/sfo-template.mo po/templates/homeproxy.pot
sh -n root/etc/init.d/homeproxy root/etc/homeproxy/scripts/client_transaction.sh
git diff --check
# All passed
```

Python ran with the dev container's ucode executable and modules copied into `/tmp`, and the verified cached sing-box 1.14.6 binary (Go 1.26.11, CGO disabled). The cached package SHA-256 matched `a992dfd7aec54f5a75c500d075284ec0367d5d557eb17c610653685e6a64b474`.

Additional checks in `homeproxy-native-validation`, all isolated under `/tmp`:

- Native UCI catalog and client generation using the factory custom profile; actual 1.14.6 `sing-box check` passed.
- Native `utpl` rendering and read-only `nft -c` validation passed.
- Temporary procd service: client PID changed, server PID preserved; service removed after the check.
- Live `/etc/config/homeproxy` SHA-256 remained `87bda310775d6921ed3c0d117484a972fc220df17c46f8d645ec3593b94e8939`.

`compose.override.yaml` is unchanged and remains untracked. No live package install or deployment was performed. Browser acceptance and clean package build/install remain in Stage 4. Stage 2 lifecycle reference validation, locking, revisions and subscription GID changes have not started; HomeProxy naming is retained pending Stage 3.

## File inventory

`M` modified, `A` added, `D` deleted. This report is also newly added.

- `M` `dev/entrypoint.sh`
- `M` `dev/setup-mounted.sh`
- `M` `docs/development-and-installation.md`
- `M` `docs/native-profiles.md`
- `M` `docs/native-routing-validation-2026-12-07.md`
- `M` `docs/node-references.md`
- `M` `docs/project-audit.md`
- `M` `docs/testing.md`
- `M` `htdocs/luci-static/resources/homeproxy/policy_editor.js`
- `M` `htdocs/luci-static/resources/homeproxy/profile_store.js`
- `M` `htdocs/luci-static/resources/view/homeproxy/client.css`
- `M` `htdocs/luci-static/resources/view/homeproxy/client.js`
- `M` `htdocs/luci-static/resources/view/homeproxy/node.js`
- `M` `po/templates/homeproxy.pot`
- `M` `po/zh_Hans/homeproxy.po`
- `M` `root/etc/config/homeproxy`
- `M` `root/etc/homeproxy/scripts/client_rpc.uc`
- `M` `root/etc/homeproxy/scripts/client_transaction.sh`
- `M` `root/etc/homeproxy/scripts/firewall_post.ut`
- `M` `root/etc/homeproxy/scripts/firewall_pre.uc`
- `M` `root/etc/homeproxy/scripts/generate_client.uc`
- `D` `root/etc/homeproxy/scripts/migrate_config.uc`
- `M` `root/etc/homeproxy/scripts/policy.uc`
- `M` `root/etc/homeproxy/scripts/policy_preview.uc`
- `M` `root/etc/homeproxy/scripts/profile_command.uc`
- `M` `root/etc/homeproxy/scripts/profile_model.uc`
- `M` `root/etc/homeproxy/scripts/profile_value.uc`
- `M` `root/etc/homeproxy/scripts/router.uc`
- `M` `root/etc/homeproxy/scripts/update_subscriptions.uc`
- `M` `root/etc/init.d/homeproxy`
- `D` `root/etc/uci-defaults/luci-homeproxy-migration`
- `M` `tests/client-performance.test.mjs`
- `M` `tests/client-workspace.test.mjs`
- `M` `tests/native-policy.test.mjs`
- `M` `tests/node-references.test.mjs`
- `M` `tests/policy-draft.test.mjs`
- `M` `tests/policy-transfer.test.mjs`
- `M` `tests/profile-store.test.mjs`
- `M` `tests/support/client-view.mjs`
- `M` `tests/test_client_transaction.py`
- `M` `tests/test_dns_evaluation.py`
- `M` `tests/test_generator.py`
- `M` `tests/test_instance_selection.py`
- `D` `tests/test_node_migration.py`
- `M` `tests/test_share_link_generation.py`
- `M` `tests/test_subscription_import.py`
- `M` `tests/test_subscription_integrity.py`
- `M` `tests/test_subscription_references.py`
- `M` `tests/test_subscription_transaction.py`
- `M` `tests/unit/test_policy.py`
- `M` `tests/unit/test_profile_model.py`
- `A` `tests/test_core_restart.py`
- `A` `tests/unit/test_profile_command.py`
