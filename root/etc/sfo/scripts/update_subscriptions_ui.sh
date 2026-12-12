#!/bin/sh
# cgi-exec reports HTTP transport success even when a command fails. Preserve
# the updater's exit status explicitly for the UI, without exposing feed URLs.
umask 077
mkdir -p /var/run/sfo || exit 1
/bin/sh /etc/sfo/scripts/subscription-transaction.sh "$@" >>/var/run/sfo/sfo.log 2>&1
status=$?
printf '{"code":%d}\n' "$status"
