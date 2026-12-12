#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Fetch in isolation, merge against the latest config, then activate under service.lock.
set -eu
umask 077
scripts=/etc/homeproxy/scripts
root=/var/run/homeproxy
mkdir -p "$root"
. "$scripts/transaction_common.sh"
work=$(mktemp -d "$root/subscription.XXXXXX")
committed=0 activating=0 preserve=0 resources_changed=0
client=0 server=0
resource_firewall=0
finish() {
 result=$?; trap - EXIT HUP INT TERM
 hp_clear_runtime_config
 unset HP_OUTPUT_DIR HP_SUBSCRIPTION_SOURCE HP_SUBSCRIPTION_PHASE
 if [ "$result" -ne 0 ]; then
  if [ "$committed" = 1 ]; then hp_rollback_config || preserve=1; fi
  if [ "$resources_changed" = 1 ]; then
   hp_lock_commit && hp_restore_resource && hp_unlock_commit || preserve=1
  fi
  if [ "$activating" = 1 ] && [ "$preserve" = 0 ]; then
   hp_runtime_config || preserve=1
   /etc/init.d/homeproxy restart_core || preserve=1
   hp_wait_state "$client" "$server" || preserve=1
  fi
 fi
 if [ "$preserve" = 1 ]; then echo "Recovery configuration retained at $work/original/homeproxy" >&2
 else rm -rf "$work"; fi
 exit "$result"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/fetch-original" "$work/fetched" "$work/original" "$work/config" "$work/save" "$work/output"
# Neither service.lock nor commit.lock is held during network I/O or parsing.
hp_lock_fetch || exit 1
cp /etc/config/homeproxy "$work/fetch-original/homeproxy"
cp "$work/fetch-original/homeproxy" "$work/fetched/homeproxy"
export HP_UCI_CONF_DIR="$work/fetched" HP_UCI_SAVE_DIR="$work/save" HP_OUTPUT_DIR="$work/output"
export HP_SUBSCRIPTION_SOURCE="${1-}" HP_SUBSCRIPTION_PHASE=fetch
if [ "${HP_UPDATE_RESOURCES:-0}" = 1 ]; then
 needed=$(ucode -L "$scripts/*.uc" -e 'import{cursor}from"uci";import{requiresChinaIP}from"policy";const u=cursor(getenv("HP_UCI_CONF_DIR"),getenv("HP_UCI_SAVE_DIR"));print(u.get("homeproxy","config","enabled")==="1" && requiresChinaIP(u)?"1":"0");')
 if [ "$needed" = 1 ] || [ "${HP_FORCE_RESOURCE:-0}" = 1 ]; then
  if ! "$scripts/update_resources.sh" cn_ip --stage "$work/resource"; then
   if [ "${HP_FORCE_RESOURCE:-0}" = 1 ] || [ ! -s /etc/homeproxy/resources/cn-ip/current/rules.srs ]; then exit 1; fi
   rm -rf "$work/resource"
   echo 'China IP fetch failed; keeping current resources and continuing subscription maintenance' >&2
  fi
 fi
fi
[ "${HP_SKIP_SUBSCRIPTIONS:-0}" = 1 ] || ucode "$scripts/update_subscriptions.uc"
if [ ! -s /etc/homeproxy/resources/cn-ip/current/rules.srs ] && [ ! -s "$work/resource/version" ]; then
 "$scripts/update_resources.sh" cn_ip --seed-stage "$work/resource"
fi
hp_unlock_fetch
unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_OUTPUT_DIR HP_SUBSCRIPTION_SOURCE HP_SUBSCRIPTION_PHASE
# A fixed order keeps activation and recovery consistent without blocking on a fetch.
hp_lock_service || exit 1
hp_lock_commit || exit 1
cp /etc/config/homeproxy "$work/original/homeproxy"
cp "$work/original/homeproxy" "$work/config/homeproxy"
state=$(hp_state);client=${state% *};server=${state#* }
export HP_UCI_CONF_DIR="$work/config" HP_UCI_SAVE_DIR="$work/save" HP_OUTPUT_DIR="$work/output"
changed=0
if [ "${HP_SKIP_SUBSCRIPTIONS:-0}" != 1 ]; then
 changed=$(ucode "$scripts/subscription_merge.uc" "$work/fetch-original" "$work/fetched" "$work/config" "$work/save")
fi
hp_publish_resource
if [ "$resources_changed" = 1 ]; then
 resource_firewall=$(ucode -e 'import{cursor}from"uci";const u=cursor(getenv("HP_UCI_CONF_DIR"),getenv("HP_UCI_SAVE_DIR"));print(u.get("homeproxy","control","bypass_cn_traffic")==="1"?"1":"0");')
fi
if [ "$client" = 1 ] && { [ "$changed" = 1 ] || [ "$resources_changed" = 1 ]; }; then
 /etc/init.d/homeproxy check_client || exit 1
 # Resource changes may affect early CN bypass. Node-only updates never touch fw4.
 if [ "$resource_firewall" = 1 ]; then HP_FIREWALL_RUNNING=0 /etc/init.d/homeproxy check_access || exit 1; fi
fi
cmp -s /etc/config/homeproxy "$work/original/homeproxy" || { echo 'Configuration changed during validation; retry' >&2; exit 1; }
if [ "$changed" = 1 ]; then hp_replace "$work/config/homeproxy";committed=1; fi
hp_unlock_commit
unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_OUTPUT_DIR
if [ "$client" = 1 ] && { [ "$changed" = 1 ] || [ "$resources_changed" = 1 ]; }; then
 activating=1
 hp_runtime_config || exit 1
 /etc/init.d/homeproxy restart_core
 hp_wait_state "$client" "$server" || exit 1
 if [ "$resource_firewall" = 1 ]; then /etc/init.d/homeproxy apply_access || exit 1; fi
fi
committed=0 activating=0 resources_changed=0
