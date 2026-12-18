#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Rule-sets are updated natively by sing-box; cron only updates subscriptions.
set -eu
[ "$(uci -q get sfo.subscription.auto_update)" = 1 ] || exit 0
/bin/sh /etc/sfo/scripts/subscription-transaction.sh
