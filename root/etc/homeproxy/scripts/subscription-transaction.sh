#!/bin/sh
# Stage and validate updates; preserve stopped instances and roll back activation errors.
set -eu
umask 077
scripts=/etc/homeproxy/scripts
root=/var/run/homeproxy
mkdir -p "$root"
lock="$root/subscription-update.lock"
mkdir "$lock" 2>/dev/null || { echo 'Subscription update already running' >&2; exit 1; }
work='' install_file='' stopped=0 committed=0 activating=0 keep_recovery=0
client_was_running=0 server_was_running=0
resource_root=/etc/homeproxy/resources/cn-ip
resource_rollback=0 resource_before='' resource_after=''
resources_changed=${HP_RESOURCES_CHANGED:-0}
service_state() {
 ucode -e 'import {connect} from "ubus"; const services=connect().call("service","list",{name:"homeproxy"}); if(type(services)!=="object")die("Unable to read service state"); const s=services.homeproxy?.instances; printf("%d %d",s?.["sing-box-c"]?.running ? 1 : 0,s?.["sing-box-s"]?.running ? 1 : 0);'
}
wait_for_instances() {
 attempts=0
 while [ "$attempts" -lt 5 ]; do
  state=$(service_state) || state=''
  sleep 1
  if [ "$state" = "$client_was_running $server_was_running" ] && [ "$(service_state)" = "$state" ]; then
   return 0
  fi
  attempts=$((attempts + 1))
 done
 echo 'HomeProxy instances failed to return to their previous running state' >&2
 return 1
}
restore_instances() {
 HP_START_CLIENT="$client_was_running" HP_START_SERVER="$server_was_running" /etc/init.d/homeproxy start && wait_for_instances
}
restart_instances() {
 HP_START_CLIENT="$client_was_running" HP_START_SERVER="$server_was_running" /etc/init.d/homeproxy restart && wait_for_instances
}
no_pending_changes() {
 changes=$(uci changes homeproxy) && [ -z "$changes" ]
}
replace_config() {
 install_file=$(mktemp /etc/config/.homeproxy-subscription.XXXXXX) || return 1
 cat "$1" > "$install_file" || return 1
 chmod 600 "$install_file" || return 1
 mv "$install_file" /etc/config/homeproxy || return 1
 install_file=''
}
finish() {
 result=$?
 trap - EXIT HUP INT TERM
 unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_OUTPUT_DIR HP_SUBSCRIPTION_SOURCE
 # Restore the shared generation before regenerating firewall/core configs.
 if [ "$resource_rollback" = 1 ]; then
  if [ "$(readlink "$resource_root/current" 2>/dev/null || true)" != "$resource_after" ]; then
   echo 'IP resource changed during activation; newer generation preserved' >&2
   keep_recovery=1; result=1
  elif [ -n "$resource_before" ]; then
   rm -f "$resource_root/rollback"
   ln -s "$resource_before" "$resource_root/rollback"
   ucode -e 'import{rename}from"fs";if(!rename(ARGV[0],ARGV[1]))die("Resource rollback failed");' "$resource_root/rollback" "$resource_root/current" || { keep_recovery=1; result=1; }
  else
   rm -f "$resource_root/current"
  fi
 fi
 if [ "$committed" = 1 ]; then
  if cmp -s /etc/config/homeproxy "$work/config/homeproxy" && no_pending_changes; then
   if ! replace_config "$work/original"; then keep_recovery=1; result=1; fi
  elif ! cmp -s /etc/config/homeproxy "$work/original"; then
   echo 'Configuration changed during activation; rollback will not overwrite newer edits' >&2
   keep_recovery=1; result=1
  fi
 fi
 if [ "$keep_recovery" = 0 ] && { [ "$stopped" = 1 ] || [ "$activating" = 1 ]; }; then
  if [ "$activating" = 1 ]; then /etc/init.d/homeproxy stop || true; fi
  if ! restore_instances; then keep_recovery=1; result=1; fi
 fi
 [ -z "$install_file" ] || rm -f "$install_file"
 if [ "$keep_recovery" = 1 ]; then echo "Recovery configuration retained at $work/original" >&2
 elif [ -n "$work" ]; then rm -rf "$work"; fi
 rmdir "$lock"
 exit "$result"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
work=$(mktemp -d "$root/subscription.XXXXXX")
mkdir "$work/config" "$work/save" "$work/output"
no_pending_changes || { echo 'Save or discard pending HomeProxy changes first' >&2; exit 1; }
cp /etc/config/homeproxy "$work/original"
cp "$work/original" "$work/config/homeproxy"
state=$(service_state)
case "$state" in '0 0'|'0 1'|'1 0'|'1 1') ;; *) echo 'Unable to determine service state' >&2; exit 1;; esac
client_was_running=${state% *}; server_was_running=${state#* }
if [ "${HP_UPDATE_RESOURCES:-0}" = 1 ]; then
 needed=$(ucode -L '/etc/homeproxy/scripts/*.uc' -e 'import{cursor}from"uci";import{requiresChinaIP}from"policy";let u=cursor();print(u.get("homeproxy","config","enabled")==="1" && requiresChinaIP(u)?"1":"0");')
 if [ "$needed" = 1 ] || [ "${HP_FORCE_RESOURCE:-0}" = 1 ]; then
  resource_before=$(readlink "$resource_root/current" 2>/dev/null || true)
  status=0
  "$scripts/update_resources.sh" cn_ip || status=$?
  case "$status" in
   0) resources_changed=1; resource_rollback=1; resource_after=$(readlink "$resource_root/current");;
   3) ;; # Unchanged generation.
   *)
    if [ "${HP_FORCE_RESOURCE:-0}" = 1 ] || [ ! -s "$resource_root/current/rules.srs" ]; then exit "$status"; fi
    echo 'China IP update failed; retaining the current resource and continuing subscription maintenance' >&2;;
  esac
 fi
fi
export HP_UCI_CONF_DIR="$work/config" HP_UCI_SAVE_DIR="$work/save" HP_OUTPUT_DIR="$work/output"
export HP_SUBSCRIPTION_SOURCE="${1-}"
uci -c "$HP_UCI_CONF_DIR" -P "$HP_UCI_SAVE_DIR" export homeproxy > "$work/original.export"
via_proxy=$(uci -c "$HP_UCI_CONF_DIR" -q get homeproxy.subscription.update_via_proxy || true)
urls=$(uci -c "$HP_UCI_CONF_DIR" -q get homeproxy.subscription.subscription_url || true)
if [ "${HP_SKIP_SUBSCRIPTIONS:-0}" != 1 ] && [ -n "$urls" ] && [ "$via_proxy" != 1 ] && [ "$client_was_running" = 1 ]; then
 stopped=1
 /etc/init.d/homeproxy stop
fi
[ "${HP_SKIP_SUBSCRIPTIONS:-0}" = 1 ] || ucode "$scripts/update_subscriptions.uc"
uci -c "$HP_UCI_CONF_DIR" -P "$HP_UCI_SAVE_DIR" export homeproxy > "$work/candidate.export"
if cmp -s "$work/original.export" "$work/candidate.export"; then
 echo 'Subscription configuration unchanged'
 # Both native routing and optional early bypass use the same IP generation.
 if [ "$resources_changed" = 1 ] && [ "$client_was_running" = 1 ]; then
  unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_OUTPUT_DIR HP_SUBSCRIPTION_SOURCE
  activating=1
  restart_instances
  activating=0 stopped=0
 fi
 resource_rollback=0
 exit 0
fi
client_enabled=$(uci -c "$HP_UCI_CONF_DIR" -P "$HP_UCI_SAVE_DIR" -q get homeproxy.config.enabled || true)
[ "$client_enabled" != 1 ] || ucode "$scripts/generate_client.uc"
enabled=$(uci -c "$HP_UCI_CONF_DIR" -P "$HP_UCI_SAVE_DIR" -q get homeproxy.server.enabled || true)
[ "$enabled" != 1 ] || ucode "$scripts/generate_server.uc"
set --
for candidate in "$HP_OUTPUT_DIR"/sing-box-*.json; do [ ! -f "$candidate" ] || set -- "$@" "$candidate"; done
[ "$#" -eq 0 ] || ucode "$scripts/validate.uc" "$@"
# Check again just before atomic replacement; never restore over concurrent edits.
install_file=$(mktemp /etc/config/.homeproxy-subscription.XXXXXX)
cat "$work/config/homeproxy" > "$install_file"
chmod 600 "$install_file"
cmp -s /etc/config/homeproxy "$work/original" && no_pending_changes || { echo 'Configuration changed during update; retry' >&2; exit 1; }
committed=1
mv "$install_file" /etc/config/homeproxy
install_file=''
unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_OUTPUT_DIR HP_SUBSCRIPTION_SOURCE
# Updating a stopped service must not start it, including fully disabled setups.
if [ "$client_was_running" = 1 ]; then
 activating=1
 restart_instances
fi
committed=0 activating=0 stopped=0 resource_rollback=0
