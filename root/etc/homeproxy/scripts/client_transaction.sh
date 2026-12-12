#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Target-scoped client commits; slow fetches use a separate lock.
set -eu
umask 077
scripts=/etc/homeproxy/scripts
root=/var/run/homeproxy
mkdir -p "$root"
. "$scripts/transaction_common.sh"
work=$(mktemp -d "$root/client-update.XXXXXX")
committed=0 activating=0 preserve=0
client=0 server=0
apply=none lifecycle=
finish() {
 status=$?; trap - EXIT HUP INT TERM
 hp_clear_runtime_config
 unset HP_OUTPUT_DIR HP_FIREWALL_RUNNING
 if [ "$status" -ne 0 ] && [ "$committed" = 1 ]; then
  if hp_rollback_config >> "$root/homeproxy.log" 2>&1; then
   if [ "$activating" = 1 ]; then
    hp_runtime_config || preserve=1
    if [ "$apply" = core ] && [ -z "$lifecycle" ]; then
     /etc/init.d/homeproxy restart_core >> "$root/homeproxy.log" 2>&1 || preserve=1
    else hp_apply_state "$client" "$server" >> "$root/homeproxy.log" 2>&1 || preserve=1; fi
    hp_wait_state "$client" "$server" || preserve=1
   fi
  else preserve=1; fi
 fi
 if [ "$preserve" = 1 ]; then echo "Recovery configuration retained at $work/original/homeproxy" >> "$root/homeproxy.log"; fi
 if [ "$status" -ne 0 ] && [ ! -s "$work/error.json" ]; then echo '{"error":"Update failed; the previous configuration was preserved. Check the HomeProxy log."}' > "$work/error.json"; fi
 if [ "$status" -ne 0 ]; then cat "$work/error.json"; fi
 [ "$preserve" = 1 ] || rm -rf "$work"
 exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/config" "$work/save" "$work/original" "$work/original-save"
cat > "$work/request.json"
[ "$(wc -c < "$work/request.json")" -le 1048576 ] || { echo '{"error":"Client request is too large"}' > "$work/error.json"; exit 1; }
# Bootstrap the bundled resource before acquiring service/commit locks.
if [ ! -s /etc/homeproxy/resources/cn-ip/current/rules.srs ]; then
 need_seed=$(ucode -L "$scripts/*.uc" -e 'import{readfile}from"fs";import{cursor}from"uci";import{connect}from"ubus";import{needsChinaResource}from"config_state";const r=json(readfile(ARGV[0])),running=connect().call("service","list",{name:"homeproxy"})?.homeproxy?.instances?.["sing-box-c"]?.running;print((running || r.operation==="set_enabled" && r.enabled===true) && needsChinaResource(cursor(),r)?"1":"0");' "$work/request.json")
 if [ "$need_seed" = 1 ]; then
  seed_status=0;"$scripts/update_resources.sh" cn_ip --seed || seed_status=$?
  [ "$seed_status" = 0 ] || [ "$seed_status" = 3 ] || exit 1
 fi
fi
hp_lock_service || exit 1
hp_lock_commit || exit 1
cp /etc/config/homeproxy "$work/original/homeproxy"
cp "$work/original/homeproxy" "$work/config/homeproxy"
previous=$(hp_state);client=${previous% *};server=${previous#* }
export HP_UCI_CONF_DIR="$work/config" HP_UCI_SAVE_DIR="$work/save" HP_ORIGINAL_CONF_DIR="$work/original" HP_ORIGINAL_SAVE_DIR="$work/original-save"
if ! ucode "$scripts/profile_command.uc" stage "$work/request.json" > "$work/decision.json" 2>>"$root/homeproxy.log"; then cp "$work/decision.json" "$work/error.json"; exit 1; fi
apply=$(jsonfilter -i "$work/decision.json" -e '@.apply')
lifecycle=$(jsonfilter -i "$work/decision.json" -e '@.lifecycle')
case "$apply" in none|firewall|core|core_and_firewall) ;; *) exit 1;; esac
case "$lifecycle" in start|stop|'') ;; *) exit 1;; esac
# Power transitions are explicit and separate from the four configuration levels.
if [ "$lifecycle" = start ] && [ "$client" = 1 ]; then lifecycle=; fi
if [ "$lifecycle" = stop ] && [ "$client" = 0 ]; then lifecycle=; fi
if [ "$client" = 0 ] && [ -z "$lifecycle" ]; then apply=none; fi
if [ "$apply" = core ] || [ "$apply" = core_and_firewall ] || [ "$lifecycle" = start ]; then
 HP_START_CLIENT=1 HP_START_SERVER="$server" /etc/init.d/homeproxy check_client >> "$root/homeproxy.log" 2>&1 || exit 1
fi
if [ "$apply" = firewall ] || [ "$apply" = core_and_firewall ] || [ "$lifecycle" = start ]; then
 HP_FIREWALL_RUNNING=0 /etc/init.d/homeproxy check_access >> "$root/homeproxy.log" 2>&1 || exit 1
fi
cmp -s /etc/config/homeproxy "$work/original/homeproxy" || { echo '{"error":"Configuration changed during validation; retry"}' > "$work/error.json"; exit 1; }
if ! cmp -s "$work/original/homeproxy" "$work/config/homeproxy"; then hp_replace "$work/config/homeproxy";committed=1; fi
hp_unlock_commit
unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_ORIGINAL_CONF_DIR HP_ORIGINAL_SAVE_DIR
if [ "$apply" != none ] || [ -n "$lifecycle" ]; then hp_runtime_config || exit 1; fi
if [ "$apply" = firewall ]; then
 /etc/init.d/homeproxy apply_access >> "$root/homeproxy.log" 2>&1 || exit 1
elif [ "$apply" = core ] && [ -z "$lifecycle" ]; then
 activating=1
 /etc/init.d/homeproxy restart_core >> "$root/homeproxy.log" 2>&1 || exit 1
 hp_wait_state "$client" "$server" || exit 1
 activating=0
elif [ "$apply" = core_and_firewall ] || [ -n "$lifecycle" ]; then
 target="$client";[ "$lifecycle" != start ] || target=1;[ "$lifecycle" != stop ] || target=0
 activating=1
 hp_apply_state "$target" "$server" >> "$root/homeproxy.log" 2>&1 || exit 1
 hp_wait_state "$target" "$server" || exit 1
 activating=0
fi
committed=0
hp_clear_runtime_config
ucode "$scripts/profile_command.uc" refresh_runtime 2>>"$root/homeproxy.log" || true
ucode "$scripts/profile_command.uc" get
