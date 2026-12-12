#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Fetch in isolation, merge against the latest config, then activate under service.lock.
set -eu
umask 077
scripts=/etc/sfo/scripts
root=/var/run/sfo
mkdir -p "$root"
. "$scripts/transaction_common.sh"
work=$(mktemp -d "$root/subscription.XXXXXX")
committed=0 activating=0 preserve=0 resources_changed=0
client=0 server=0
resource_firewall=0
finish() {
 result=$?; trap - EXIT HUP INT TERM
 sfo_clear_runtime_config
 unset SFO_OUTPUT_DIR SFO_SUBSCRIPTION_SOURCE SFO_SUBSCRIPTION_PHASE
 if [ "$result" -ne 0 ]; then
  if [ "$committed" = 1 ]; then sfo_rollback_config || preserve=1; fi
  if [ "$resources_changed" = 1 ]; then
   sfo_lock_commit && sfo_restore_resource && sfo_unlock_commit || preserve=1
  fi
  if [ "$activating" = 1 ] && [ "$preserve" = 0 ]; then
   sfo_runtime_config || preserve=1
   /etc/init.d/sfo restart_core || preserve=1
   sfo_wait_state "$client" "$server" || preserve=1
  fi
 fi
 if [ "$preserve" = 1 ]; then echo "Recovery configuration retained at $work/original/sfo" >&2
 else rm -rf "$work"; fi
 exit "$result"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/fetch-original" "$work/fetched" "$work/original" "$work/config" "$work/save" "$work/output"
# Neither service.lock nor commit.lock is held during network I/O or parsing.
sfo_lock_fetch || exit 1
cp /etc/config/sfo "$work/fetch-original/sfo"
cp "$work/fetch-original/sfo" "$work/fetched/sfo"
export SFO_UCI_CONF_DIR="$work/fetched" SFO_UCI_SAVE_DIR="$work/save" SFO_OUTPUT_DIR="$work/output"
export SFO_SUBSCRIPTION_SOURCE="${1-}" SFO_SUBSCRIPTION_PHASE=fetch
if [ "${SFO_UPDATE_RESOURCES:-0}" = 1 ]; then
 needed=$(ucode -L "$scripts/*.uc" -e 'import{cursor}from"uci";import{requiresChinaIP}from"policy";const u=cursor(getenv("SFO_UCI_CONF_DIR"),getenv("SFO_UCI_SAVE_DIR"));print(u.get("sfo","config","enabled")==="1" && requiresChinaIP(u)?"1":"0");')
 if [ "$needed" = 1 ] || [ "${SFO_FORCE_RESOURCE:-0}" = 1 ]; then
  if ! "$scripts/update_resources.sh" cn_ip --stage "$work/resource"; then
   if [ "${SFO_FORCE_RESOURCE:-0}" = 1 ] || [ ! -s /etc/sfo/resources/cn-ip/current/rules.srs ]; then exit 1; fi
   rm -rf "$work/resource"
   echo 'China IP fetch failed; keeping current resources and continuing subscription maintenance' >&2
  fi
 fi
fi
[ "${SFO_SKIP_SUBSCRIPTIONS:-0}" = 1 ] || ucode "$scripts/update_subscriptions.uc"
if [ ! -s /etc/sfo/resources/cn-ip/current/rules.srs ] && [ ! -s "$work/resource/version" ]; then
 "$scripts/update_resources.sh" cn_ip --seed-stage "$work/resource"
fi
sfo_unlock_fetch
unset SFO_UCI_CONF_DIR SFO_UCI_SAVE_DIR SFO_OUTPUT_DIR SFO_SUBSCRIPTION_SOURCE SFO_SUBSCRIPTION_PHASE
# A fixed order keeps activation and recovery consistent without blocking on a fetch.
sfo_lock_service || exit 1
sfo_lock_commit || exit 1
cp /etc/config/sfo "$work/original/sfo"
cp "$work/original/sfo" "$work/config/sfo"
state=$(sfo_state);client=${state% *};server=${state#* }
export SFO_UCI_CONF_DIR="$work/config" SFO_UCI_SAVE_DIR="$work/save" SFO_OUTPUT_DIR="$work/output"
changed=0
if [ "${SFO_SKIP_SUBSCRIPTIONS:-0}" != 1 ]; then
 changed=$(ucode "$scripts/subscription_merge.uc" "$work/fetch-original" "$work/fetched" "$work/config" "$work/save")
fi
sfo_publish_resource
if [ "$resources_changed" = 1 ]; then
 resource_firewall=$(ucode -e 'import{cursor}from"uci";const u=cursor(getenv("SFO_UCI_CONF_DIR"),getenv("SFO_UCI_SAVE_DIR"));print(u.get("sfo","control","bypass_cn_traffic")==="1"?"1":"0");')
fi
if [ "$client" = 1 ] && { [ "$changed" = 1 ] || [ "$resources_changed" = 1 ]; }; then
 /etc/init.d/sfo check_client || exit 1
 # Resource changes may affect early CN bypass. Node-only updates never touch fw4.
 if [ "$resource_firewall" = 1 ]; then SFO_FIREWALL_RUNNING=0 /etc/init.d/sfo check_access || exit 1; fi
fi
cmp -s /etc/config/sfo "$work/original/sfo" || { echo 'Configuration changed during validation; retry' >&2; exit 1; }
if [ "$changed" = 1 ]; then sfo_replace "$work/config/sfo";committed=1; fi
sfo_unlock_commit
unset SFO_UCI_CONF_DIR SFO_UCI_SAVE_DIR SFO_OUTPUT_DIR
if [ "$client" = 1 ] && { [ "$changed" = 1 ] || [ "$resources_changed" = 1 ]; }; then
 activating=1
 sfo_runtime_config || exit 1
 /etc/init.d/sfo restart_core
 sfo_wait_state "$client" "$server" || exit 1
 if [ "$resource_firewall" = 1 ]; then /etc/init.d/sfo apply_access || exit 1; fi
fi
committed=0 activating=0 resources_changed=0
