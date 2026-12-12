#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu
needed=$(ucode -L '/etc/sfo/scripts/*.uc' -e 'import{cursor}from"uci";import{requiresChinaIP}from"policy";print(requiresChinaIP(cursor(getenv("SFO_UCI_CONF_DIR"),getenv("SFO_UCI_SAVE_DIR")))?"1":"0");')
[ "$needed" = 1 ] || exit 0
[ -s /etc/sfo/resources/cn-ip/current/rules.srs ] && exit 0
status=0
/etc/sfo/scripts/update_resources.sh cn_ip --seed || status=$?
[ "$status" = 0 ] || [ "$status" = 3 ]
