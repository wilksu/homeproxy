#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Remote domain rule-sets are updated by sing-box itself.
set -eu
skip=1
[ "$(uci -q get homeproxy.subscription.auto_update)" != 1 ] || skip=0
HP_SKIP_SUBSCRIPTIONS="$skip" HP_UPDATE_RESOURCES=1 /bin/sh /etc/homeproxy/scripts/subscription-transaction.sh
