#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Target-scoped client commits; slow fetches use a separate lock.
set -eu
umask 077
scripts=/etc/sfo/scripts
root=/var/run/sfo
mkdir -p "$root"
. "$scripts/transaction_common.sh"
work=$(mktemp -d "$root/client-update.XXXXXX")
committed=0 activating=0 preserve=0
client=0 server=0
apply=none lifecycle=
finish() {
 status=$?; trap - EXIT HUP INT TERM
 sfo_clear_runtime_config
 unset SFO_OUTPUT_DIR SFO_FIREWALL_RUNNING
 if [ "$status" -ne 0 ] && [ "$committed" = 1 ]; then
  if sfo_rollback_config >> "$root/sfo.log" 2>&1; then
   if [ "$activating" = 1 ]; then
    sfo_runtime_config || preserve=1
    if [ "$apply" = core ] && [ -z "$lifecycle" ]; then
     /etc/init.d/sfo restart_core >> "$root/sfo.log" 2>&1 || preserve=1
    else sfo_apply_state "$client" "$server" >> "$root/sfo.log" 2>&1 || preserve=1; fi
    sfo_wait_state "$client" "$server" || preserve=1
   fi
  else preserve=1; fi
 fi
 if [ "$preserve" = 1 ]; then echo "Recovery configuration retained at $work/original/sfo" >> "$root/sfo.log"; fi
 if [ "$status" -ne 0 ] && [ ! -s "$work/error.json" ]; then echo '{"error":"Update failed; the previous configuration was preserved. Check the SFO log."}' > "$work/error.json"; fi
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
if [ ! -s /etc/sfo/resources/cn-ip/current/rules.srs ]; then
 need_seed=$(ucode -L "$scripts/*.uc" -e 'import{readfile}from"fs";import{cursor}from"uci";import{connect}from"ubus";import{needsChinaResource}from"config_state";const r=json(readfile(ARGV[0])),running=connect().call("service","list",{name:"sfo"})?.sfo?.instances?.["sing-box-c"]?.running;print((running || r.operation==="set_enabled" && r.enabled===true) && needsChinaResource(cursor(),r)?"1":"0");' "$work/request.json")
 if [ "$need_seed" = 1 ]; then
  seed_status=0;"$scripts/update_resources.sh" cn_ip --seed || seed_status=$?
  [ "$seed_status" = 0 ] || [ "$seed_status" = 3 ] || exit 1
 fi
fi
sfo_lock_service || exit 1
sfo_lock_commit || exit 1
cp /etc/config/sfo "$work/original/sfo"
cp "$work/original/sfo" "$work/config/sfo"
previous=$(sfo_state);client=${previous% *};server=${previous#* }
export SFO_UCI_CONF_DIR="$work/config" SFO_UCI_SAVE_DIR="$work/save" SFO_ORIGINAL_CONF_DIR="$work/original" SFO_ORIGINAL_SAVE_DIR="$work/original-save"
if ! ucode "$scripts/profile_command.uc" stage "$work/request.json" > "$work/decision.json" 2>>"$root/sfo.log"; then cp "$work/decision.json" "$work/error.json"; exit 1; fi
apply=$(jsonfilter -i "$work/decision.json" -e '@.apply')
lifecycle=$(jsonfilter -i "$work/decision.json" -e '@.lifecycle')
case "$apply" in none|firewall|core|core_and_firewall) ;; *) exit 1;; esac
case "$lifecycle" in start|stop|'') ;; *) exit 1;; esac
# Power transitions are explicit and separate from the four configuration levels.
if [ "$lifecycle" = start ] && [ "$client" = 1 ]; then lifecycle=; fi
if [ "$lifecycle" = stop ] && [ "$client" = 0 ]; then lifecycle=; fi
if [ "$client" = 0 ] && [ -z "$lifecycle" ]; then apply=none; fi
if [ "$apply" = core ] || [ "$apply" = core_and_firewall ] || [ "$lifecycle" = start ]; then
 SFO_START_CLIENT=1 SFO_START_SERVER="$server" /etc/init.d/sfo check_client >> "$root/sfo.log" 2>&1 || exit 1
fi
if [ "$apply" = firewall ] || [ "$apply" = core_and_firewall ] || [ "$lifecycle" = start ]; then
 SFO_FIREWALL_RUNNING=0 /etc/init.d/sfo check_access >> "$root/sfo.log" 2>&1 || exit 1
fi
cmp -s /etc/config/sfo "$work/original/sfo" || { echo '{"error":"Configuration changed during validation; retry"}' > "$work/error.json"; exit 1; }
if ! cmp -s "$work/original/sfo" "$work/config/sfo"; then sfo_replace "$work/config/sfo";committed=1; fi
sfo_unlock_commit
unset SFO_UCI_CONF_DIR SFO_UCI_SAVE_DIR SFO_ORIGINAL_CONF_DIR SFO_ORIGINAL_SAVE_DIR
if [ "$apply" != none ] || [ -n "$lifecycle" ]; then sfo_runtime_config || exit 1; fi
if [ "$apply" = firewall ]; then
 /etc/init.d/sfo apply_access >> "$root/sfo.log" 2>&1 || exit 1
elif [ "$apply" = core ] && [ -z "$lifecycle" ]; then
 activating=1
 /etc/init.d/sfo restart_core >> "$root/sfo.log" 2>&1 || exit 1
 sfo_wait_state "$client" "$server" || exit 1
 activating=0
elif [ "$apply" = core_and_firewall ] || [ -n "$lifecycle" ]; then
 target="$client";[ "$lifecycle" != start ] || target=1;[ "$lifecycle" != stop ] || target=0
 activating=1
 sfo_apply_state "$target" "$server" >> "$root/sfo.log" 2>&1 || exit 1
 sfo_wait_state "$target" "$server" || exit 1
 activating=0
fi
committed=0
sfo_clear_runtime_config
ucode "$scripts/profile_command.uc" refresh_runtime 2>>"$root/sfo.log" || true
ucode "$scripts/profile_command.uc" get
