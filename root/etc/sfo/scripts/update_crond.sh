#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Remote domain rule-sets are updated by sing-box itself.
set -eu
skip=1
[ "$(uci -q get sfo.subscription.auto_update)" != 1 ] || skip=0
SFO_SKIP_SUBSCRIPTIONS="$skip" SFO_UPDATE_RESOURCES=1 /bin/sh /etc/sfo/scripts/subscription-transaction.sh
