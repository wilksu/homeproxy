#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# All profile and access writes share the subscription/resource mutation lock.
set -eu
umask 077
scripts=/etc/homeproxy/scripts
root=/var/run/homeproxy
mkdir -p "$root"
lock="$root/subscription-update.lock"
mkdir "$lock" 2>/dev/null || { echo '{"error":"Another HomeProxy update is in progress"}'; exit 1; }
work=$(mktemp -d "$root/client-update.XXXXXX")
committed=0 activating=0 preserve=0
client=0 server=0
replace() { tmp=$(mktemp /etc/config/.homeproxy-client.XXXXXX); cat "$1" > "$tmp"; chmod 600 "$tmp"; mv "$tmp" /etc/config/homeproxy; }
state() { ucode -e 'import{connect}from"ubus";const result=connect().call("service","list",{name:"homeproxy"});if(type(result)!=="object")die("Service status unavailable");const i=result.homeproxy?.instances;printf("%d %d",i?.["sing-box-c"]?.running?1:0,i?.["sing-box-s"]?.running?1:0);'; }
apply_state() {
 if [ "$1" = 0 ] && [ "$2" = 0 ]; then /etc/init.d/homeproxy stop;
 else HP_START_CLIENT="$1" HP_START_SERVER="$2" /etc/init.d/homeproxy restart; fi
}
wait_state() {
 attempts=0
 while [ "$attempts" -lt 10 ]; do
  [ "$(state)" != "$1 $2" ] || return 0
  sleep 1; attempts=$((attempts+1))
 done
 return 1
}
finish() {
 status=$?; trap - EXIT HUP INT TERM
 unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_OUTPUT_DIR HP_FIREWALL_RUNNING
 if [ "$status" -ne 0 ] && [ "$committed" = 1 ]; then
  if cmp -s /etc/config/homeproxy "$work/config/homeproxy" && [ -z "$(uci changes homeproxy)" ]; then
   replace "$work/original/homeproxy" || preserve=1
   if [ "$activating" = 1 ] && [ "$preserve" = 0 ]; then
    apply_state "$client" "$server" >> "$root/homeproxy.log" 2>&1 || preserve=1
    wait_state "$client" "$server" || preserve=1
   fi
  else preserve=1; fi
 fi
 if [ "$preserve" = 1 ]; then echo "Recovery configuration retained at $work/original/homeproxy" >> "$root/homeproxy.log"; fi
 if [ "$status" -ne 0 ] && [ ! -s "$work/error.json" ]; then echo '{"error":"Update failed; the previous configuration was preserved. Check the HomeProxy log."}' > "$work/error.json"; fi
 if [ "$status" -ne 0 ]; then cat "$work/error.json"; fi
 [ "$preserve" = 1 ] || rm -rf "$work"
 rmdir "$lock"; exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/config" "$work/save" "$work/original" "$work/original-save"
cat > "$work/request.json"
[ "$(wc -c < "$work/request.json")" -le 1048576 ] || { echo '{"error":"Client request is too large"}' > "$work/error.json"; exit 1; }
[ -z "$(uci changes homeproxy)" ] || { echo '{"error":"Save or discard pending HomeProxy changes in other pages first"}' > "$work/error.json"; exit 1; }
cp /etc/config/homeproxy "$work/original/homeproxy"
cp "$work/original/homeproxy" "$work/config/homeproxy"
export HP_CONFIG_REVISION=$(sha256sum "$work/original/homeproxy" | cut -d ' ' -f1)
previous=$(state);client=${previous% *};server=${previous#* }
export HP_UCI_CONF_DIR="$work/config" HP_UCI_SAVE_DIR="$work/save" HP_ORIGINAL_CONF_DIR="$work/original" HP_ORIGINAL_SAVE_DIR="$work/original-save"
if ! ucode "$scripts/profile_command.uc" stage "$work/request.json" > "$work/decision.json" 2>>"$root/homeproxy.log"; then cp "$work/decision.json" "$work/error.json"; exit 1; fi
apply=$(jsonfilter -i "$work/decision.json" -e '@.apply')
# A stopped client stays stopped except for an explicit enable operation.
if [ "$apply" = core ] && [ "$client" = 0 ]; then apply=none; fi
if [ "$apply" = start ] && [ "$client" = 1 ]; then apply=none; fi
if [ "$apply" = stop ] && [ "$client" = 0 ]; then apply=none; fi
if [ "$apply" = firewall ]; then
 HP_FIREWALL_RUNNING="$client" /etc/init.d/homeproxy check_access >> "$root/homeproxy.log" 2>&1 || exit 1
fi
# Core validation runs before committing/stopping. Inactive profiles never enter it.
if [ "$apply" = core ] || [ "$apply" = start ]; then
 HP_START_CLIENT=1 HP_START_SERVER="$server" /etc/init.d/homeproxy check_client >> "$root/homeproxy.log" 2>&1 || exit 1
fi
cmp -s /etc/config/homeproxy "$work/original/homeproxy" && [ -z "$(uci changes homeproxy)" ] || { echo '{"error":"Configuration changed during validation; retry"}' > "$work/error.json"; exit 1; }
if ! cmp -s "$work/original/homeproxy" "$work/config/homeproxy"; then replace "$work/config/homeproxy";committed=1; fi
unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_ORIGINAL_CONF_DIR HP_ORIGINAL_SAVE_DIR
if [ "$apply" = firewall ]; then
 /etc/init.d/homeproxy apply_access >> "$root/homeproxy.log" 2>&1 || exit 1
elif [ "$apply" = core ] || [ "$apply" = start ] || [ "$apply" = stop ]; then
 target=1;[ "$apply" != stop ] || target=0
 activating=1
 apply_state "$target" "$server" >> "$root/homeproxy.log" 2>&1 || exit 1
 wait_state "$target" "$server" || exit 1
 activating=0
fi
committed=0
ucode "$scripts/profile_command.uc" refresh_runtime 2>>"$root/homeproxy.log" || true
export HP_CONFIG_REVISION=$(sha256sum /etc/config/homeproxy | cut -d ' ' -f1)
ucode "$scripts/profile_command.uc" get
