#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# One binary IP resource, shared by native routing and optional kernel bypass.
set -eu
case "${1:-}" in cn_ip) ;; *) echo 'Usage: update_resources.sh cn_ip' >&2; exit 1;; esac
root=/etc/homeproxy/resources/cn-ip
mkdir -p "$root" /var/run/homeproxy
chmod 755 /etc/homeproxy/resources "$root"
lock=/var/run/homeproxy/update-cn-ip.lock
mkdir "$lock" 2>/dev/null || exit 2
work=$(mktemp -d "$root/.download.XXXXXX")
trap 'rm -rf "$work"; rm -f "$root/next"; rmdir "$lock"' EXIT HUP INT TERM
case "${2:-}" in
 --seed) cp /etc/homeproxy/resources/cn.srs "$work/rules.srs";;
 '') curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 45 --max-filesize 2097152 \
 'https://raw.githubusercontent.com/1715173329/IPCIDR-CHINA/rule-set/cn.srs' -o "$work/rules.srs";;
 *) echo 'Unknown resource update mode' >&2; exit 1;;
esac
previous=$(readlink "$root/current" 2>/dev/null || true)
sha=$(sha256sum "$work/rules.srs" | cut -d ' ' -f 1)
[ "$(readlink "$root/current" 2>/dev/null || true)" != "$sha" ] || exit 3
sing-box rule-set decompile --output "$work/source.json" "$work/rules.srs"
ucode /etc/homeproxy/scripts/ip_resource.uc "$work/source.json" "$work/addresses.json"
rm "$work/source.json"
printf '%s\n' "$sha" > "$work/version"
chmod 755 "$work"
chmod 644 "$work/rules.srs" "$work/addresses.json" "$work/version"
if [ -d "$root/$sha" ]; then rm -rf "$work"; else mv "$work" "$root/$sha"; fi
rm -f "$root/next"
ln -s "$sha" "$root/next"
ucode -e 'import {rename} from "fs"; if(!rename(ARGV[0],ARGV[1]))die("Cannot activate China IP resource");' "$root/next" "$root/current"
for generation in "$root"/*; do
 name=${generation##*/}
 [ "${#name}" -eq 64 ] || continue
 case "$name" in *[!a-f0-9]*) continue;; esac
 [ ! -d "$generation" ] || [ "$generation" = "$root/$sha" ] || [ "$generation" = "$root/$previous" ] || rm -rf "$generation"
done
