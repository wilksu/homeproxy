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
committed=0 activating=0 preserve=0
client=0 server=0
finish() {
 result=$?; trap - EXIT HUP INT TERM
 sfo_clear_runtime_config
 unset SFO_OUTPUT_DIR SFO_SUBSCRIPTION_SOURCE SFO_SUBSCRIPTION_PHASE
 if [ "$result" -ne 0 ]; then
  if [ "$committed" = 1 ]; then sfo_rollback_config || preserve=1; fi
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
ucode "$scripts/update_subscriptions.uc"
sfo_unlock_fetch
unset SFO_UCI_CONF_DIR SFO_UCI_SAVE_DIR SFO_OUTPUT_DIR SFO_SUBSCRIPTION_SOURCE SFO_SUBSCRIPTION_PHASE
# A fixed order keeps activation and recovery consistent without blocking on a fetch.
sfo_lock_service || exit 1
sfo_lock_commit || exit 1
cp /etc/config/sfo "$work/original/sfo"
cp "$work/original/sfo" "$work/config/sfo"
state=$(sfo_state);client=${state% *};server=${state#* }
export SFO_UCI_CONF_DIR="$work/config" SFO_UCI_SAVE_DIR="$work/save" SFO_OUTPUT_DIR="$work/output"
changed=$(ucode "$scripts/subscription_merge.uc" "$work/fetch-original" "$work/fetched" "$work/config" "$work/save")
if [ "$client" = 1 ] && [ "$changed" = 1 ]; then
 /etc/init.d/sfo check_client || exit 1
fi
cmp -s /etc/config/sfo "$work/original/sfo" || { echo 'Configuration changed during validation; retry' >&2; exit 1; }
if [ "$changed" = 1 ]; then sfo_replace "$work/config/sfo";committed=1; fi
sfo_unlock_commit
unset SFO_UCI_CONF_DIR SFO_UCI_SAVE_DIR SFO_OUTPUT_DIR
if [ "$client" = 1 ] && [ "$changed" = 1 ]; then
 activating=1
 sfo_runtime_config || exit 1
 /etc/init.d/sfo restart_core
 sfo_wait_state "$client" "$server" || exit 1
fi
committed=0 activating=0
