#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# The socket's primary GID bypasses redirect and TUN output interception.
set -eu
gid=$(cat /usr/share/sfo/fetch-gid)
actual=$(awk -F: '$1 == "sfo-fetch" { print $3; exit }' /etc/group)
[ "$actual" = "$gid" ] || { echo 'SFO fetch group is missing or has the wrong GID' >&2; exit 1; }
exec capsh --gid="$gid" --shell=/bin/sh -- -c 'exec "$@"' sfo-fetch "$@"
