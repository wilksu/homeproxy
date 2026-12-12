# SPDX-License-Identifier: GPL-2.0-only
# Lock order: fetch alone, then release it; service -> commit -> release commit -> apply.
# Persistent lock files must never be unlinked while another process may hold them.
hp_lock_fetch() {
 [ "${HP_SERVICE_LOCKED:-0}" != 1 ] || { echo 'Fetch must precede service and commit locks' >&2; return 1; }
 exec 9>"$root/fetch.lock"
 flock -n 9 || { echo 'Another HomeProxy fetch is running' >&2; return 1; }
 export HP_FETCH_LOCKED=1
}
hp_unlock_fetch() { unset HP_FETCH_LOCKED; flock -u 9; exec 9>&-; }
hp_lock_service() {
 [ "${HP_FETCH_LOCKED:-0}" != 1 ] || { echo 'Release fetch.lock before service.lock' >&2; return 1; }
 exec 8>"$root/service.lock"
 flock -w 5 8 || { echo 'HomeProxy service is busy; retry' >&2; return 1; }
 export HP_SERVICE_LOCKED=1
}
hp_lock_commit() {
 [ "${HP_FETCH_LOCKED:-0}" != 1 ] || { echo 'Release fetch.lock before commit.lock' >&2; return 1; }
 exec 7>"$root/commit.lock"
 flock -w 5 7 || { echo 'HomeProxy configuration is busy; retry' >&2; return 1; }
}
hp_unlock_commit() { flock -u 7; exec 7>&-; }
hp_replace() {
 local temporary
 temporary=$(mktemp /etc/config/.homeproxy-commit.XXXXXX) || return 1
 if ! cat "$1" > "$temporary" || ! chmod 600 "$temporary" || ! mv "$temporary" /etc/config/homeproxy; then
  rm -f "$temporary"; return 1
 fi
}
hp_state() {
 ucode -e 'import{connect}from"ubus";const s=connect().call("service","list",{name:"homeproxy"});if(type(s)!=="object")die("Service status unavailable");const i=s.homeproxy?.instances;printf("%d %d",i?.["sing-box-c"]?.running?1:0,i?.["sing-box-s"]?.running?1:0);'
}
hp_wait_state() {
 local attempts=0
 while [ "$attempts" -lt 10 ]; do
  [ "$(hp_state)" != "$1 $2" ] || return 0
  sleep 1; attempts=$((attempts+1))
 done
 return 1
}
hp_runtime_config() {
 # Pin committed data for activation; unrelated savedeltas must stay unapplied.
 mkdir -p "$work/runtime" "$work/runtime-save"
 cp /etc/config/homeproxy "$work/runtime/homeproxy" || return 1
 HP_SHELL_CONFIG="homeproxy_runtime_${work##*.}"
 cp "$work/runtime/homeproxy" "$work/runtime/$HP_SHELL_CONFIG" || return 1
 export HP_SHELL_CONFIG HP_UCI_CONF_DIR="$work/runtime" HP_UCI_SAVE_DIR="$work/runtime-save"
}
hp_clear_runtime_config() { unset HP_UCI_CONF_DIR HP_UCI_SAVE_DIR HP_SHELL_CONFIG; }
hp_apply_state() {
 if [ "$1" = 0 ] && [ "$2" = 0 ]; then /etc/init.d/homeproxy stop
 else HP_START_CLIENT="$1" HP_START_SERVER="$2" /etc/init.d/homeproxy restart; fi
}
hp_rollback_config() {
 # Preserve unrelated commits, even from tools that do not cooperate with our locks.
 hp_lock_commit || return 1
 mkdir -p "$work/recovery" "$work/recovery-save"
 cp /etc/config/homeproxy "$work/recovery/homeproxy" || return 1
 if ! ucode "$scripts/config_rollback.uc" "$work/config" "$work/original" "$work/recovery" "$work/recovery-save"; then
  hp_unlock_commit; return 1
 fi
 hp_replace "$work/recovery/homeproxy"
 local result=$?
 hp_unlock_commit
 return "$result"
}
hp_publish_resource() {
 resource_root=/etc/homeproxy/resources/cn-ip
 [ -s "$work/resource/version" ] || return 0
 resource_after=$(cat "$work/resource/version")
 resource_before=$(readlink "$resource_root/current" 2>/dev/null || true)
 [ "$resource_before" != "$resource_after" ] || return 0
 mkdir -p "$resource_root"
 if [ ! -d "$resource_root/$resource_after" ]; then
  local temporary
  temporary=$(mktemp -d "$resource_root/.publish.XXXXXX") || return 1
  cp "$work/resource/"* "$temporary/" && chmod 755 "$temporary" && chmod 644 "$temporary/"* &&
   mv "$temporary" "$resource_root/$resource_after" || { rm -rf "$temporary"; return 1; }
 fi
 rm -f "$resource_root/next"
 ln -s "$resource_after" "$resource_root/next"
 ucode -e 'import{rename}from"fs";if(!rename(ARGV[0],ARGV[1]))die("Cannot publish resource");' "$resource_root/next" "$resource_root/current" || return 1
 resources_changed=1
}
hp_restore_resource() {
 [ "$(readlink "$resource_root/current" 2>/dev/null || true)" = "$resource_after" ] || return 1
 if [ -n "$resource_before" ]; then
  rm -f "$resource_root/rollback"
  ln -s "$resource_before" "$resource_root/rollback"
  ucode -e 'import{rename}from"fs";if(!rename(ARGV[0],ARGV[1]))die("Cannot restore resource");' "$resource_root/rollback" "$resource_root/current"
 else rm -f "$resource_root/current"; fi
}
