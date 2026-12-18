#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu
umask 077
mkdir -p /etc/sfo /var/run/sfo /etc/sfo/cache
chmod 755 /var/run/sfo
chown -R sing-box:sing-box /etc/sfo/cache
chmod 700 /etc/sfo/cache
[ ! -d /etc/sfo/resources ] || chmod 755 /etc/sfo/resources
if [ ! -s /etc/sfo/api.secret ]; then
	secret_tmp=$(mktemp /etc/sfo/api.secret.XXXXXX)
	trap 'rm -f "$secret_tmp"' EXIT HUP INT TERM
	dd if=/dev/urandom bs=32 count=1 2>/dev/null | hexdump -v -e '1/1 "%02x"' > "$secret_tmp"
	[ "$(wc -c < "$secret_tmp")" -eq 64 ]
	mv "$secret_tmp" /etc/sfo/api.secret
	trap - EXIT HUP INT TERM
fi
chmod 600 /etc/sfo/api.secret

runtime_uci() { uci -c "${SFO_UCI_CONF_DIR:-/etc/config}" -t "${SFO_UCI_SAVE_DIR:-/tmp/.uci}" "$@"; }

if [ "$(runtime_uci -q get sfo.observability.native_api)" = 1 ] &&
   [ "$(runtime_uci -q get sfo.observability.external)" = 1 ] &&
   [ "$(runtime_uci -q get sfo.observability.native_dashboard)" = 1 ]; then
	mkdir -p /etc/sfo/dashboard
	chmod 755 /etc/sfo/dashboard
	chown sing-box:sing-box /etc/sfo/dashboard
fi
