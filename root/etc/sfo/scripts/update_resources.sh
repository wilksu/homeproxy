#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu
umask 077
[ "${1:-}" = cn_ip ] || { echo 'Usage: update_resources.sh cn_ip [--seed|--stage DIR]' >&2; exit 1; }
scripts=/etc/sfo/scripts
root=/var/run/sfo
mkdir -p "$root"
. "$scripts/transaction_common.sh"
case "${2:-}" in
 '') exec env SFO_SKIP_SUBSCRIPTIONS=1 SFO_UPDATE_RESOURCES=1 SFO_FORCE_RESOURCE=1 /bin/sh "$scripts/subscription-transaction.sh";;
 --seed|--stage|--seed-stage) ;;
 *) exit 1;;
esac
work=$(mktemp -d "$root/resource.XXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir "$work/resource"
own_fetch=0
if [ "${SFO_FETCH_LOCKED:-0}" != 1 ]; then sfo_lock_fetch || exit 1;own_fetch=1; fi
if [ "${2:-}" = --seed ] || [ "${2:-}" = --seed-stage ]; then cp /etc/sfo/resources/cn.srs "$work/resource/rules.srs"
else
	SFO_DIRECT_RUN_DIR="$work" ucode -L "$scripts/*.uc" -e '
		import { cursor } from "uci";
		import { directFetch } from "direct_dns";
		const u = cursor(getenv("SFO_UCI_CONF_DIR"), getenv("SFO_UCI_SAVE_DIR"));
		u.load("sfo");
		const res = directFetch(ARGV[0], {
			uci: u,
			ipv6Support: u.get("sfo", "config", "ipv6_support") || "0",
			httpsOnly: true,
			maxTime: "45",
			maxFilesize: "2097152",
			outputFile: ARGV[1],
			runDir: getenv("SFO_DIRECT_RUN_DIR") || "/var/run/sfo"
		});
		if (res.exitcode !== 0 || !match(res.status, /^2[0-9]{2}$/)) {
			if (res.stderr) warn(res.stderr + "\n");
			exit(res.exitcode || 1);
		}
	' 'https://raw.githubusercontent.com/1715173329/IPCIDR-CHINA/rule-set/cn.srs' "$work/resource/rules.srs"
fi
sing-box rule-set decompile --output "$work/source.json" "$work/resource/rules.srs"
ucode "$scripts/ip_resource.uc" "$work/source.json" "$work/resource/addresses.json"
sha256sum "$work/resource/rules.srs" | cut -d ' ' -f1 > "$work/resource/version"
if [ "$own_fetch" = 1 ]; then sfo_unlock_fetch; fi
if [ "${2:-}" = --stage ] || [ "${2:-}" = --seed-stage ]; then mkdir -p "$3";cp "$work/resource/"* "$3/";exit 0; fi
# Bootstrap publication has no network I/O under either lock.
sfo_lock_service || exit 1
sfo_lock_commit || exit 1
resources_changed=0
sfo_publish_resource
sfo_unlock_commit
[ "$resources_changed" = 1 ] || exit 3
