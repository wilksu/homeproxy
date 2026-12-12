#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# The socket's primary GID bypasses redirect and TUN output interception.
set -eu
gid=$(cat /usr/share/homeproxy/fetch-gid)
actual=$(awk -F: '$1 == "homeproxy-fetch" { print $3; exit }' /etc/group)
[ "$actual" = "$gid" ] || { echo 'HomeProxy fetch group is missing or has the wrong GID' >&2; exit 1; }
exec capsh --gid="$gid" --shell=/bin/sh -- -c 'exec "$@"' homeproxy-fetch "$@"
