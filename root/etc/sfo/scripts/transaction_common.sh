# SPDX-License-Identifier: GPL-2.0-only
# Lock order: fetch alone, then release it; service -> commit -> release commit -> apply.
# Persistent lock files must never be unlinked while another process may hold them.
sfo_lock_fetch() {
 [ "${SFO_SERVICE_LOCKED:-0}" != 1 ] || { echo 'Fetch must precede service and commit locks' >&2; return 1; }
 exec 9>"$root/fetch.lock"
 flock -n 9 || { echo 'Another SFO fetch is running' >&2; return 1; }
 export SFO_FETCH_LOCKED=1
}
sfo_unlock_fetch() { unset SFO_FETCH_LOCKED; flock -u 9; exec 9>&-; }
sfo_lock_service() {
 [ "${SFO_FETCH_LOCKED:-0}" != 1 ] || { echo 'Release fetch.lock before service.lock' >&2; return 1; }
 exec 8>"$root/service.lock"
 flock -w 5 8 || { echo 'SFO service is busy; retry' >&2; return 1; }
 export SFO_SERVICE_LOCKED=1
}
sfo_lock_commit() {
 [ "${SFO_FETCH_LOCKED:-0}" != 1 ] || { echo 'Release fetch.lock before commit.lock' >&2; return 1; }
 exec 7>"$root/commit.lock"
 flock -w 5 7 || { echo 'SFO configuration is busy; retry' >&2; return 1; }
}
sfo_unlock_commit() { flock -u 7; exec 7>&-; }
sfo_replace() {
 local temporary
 temporary=$(mktemp /etc/config/.sfo-commit.XXXXXX) || return 1
 if ! cat "$1" > "$temporary" || ! chmod 600 "$temporary" || ! mv "$temporary" /etc/config/sfo; then
  rm -f "$temporary"; return 1
 fi
}
sfo_state() {
 ucode -e 'import{connect}from"ubus";const s=connect().call("service","list",{name:"sfo"});if(type(s)!=="object")die("Service status unavailable");const i=s.sfo?.instances;printf("%d %d",i?.["sing-box-c"]?.running?1:0,i?.["sing-box-s"]?.running?1:0);'
}
sfo_wait_state() {
 local attempts=0
 while [ "$attempts" -lt 10 ]; do
  [ "$(sfo_state)" != "$1 $2" ] || return 0
  sleep 1; attempts=$((attempts+1))
 done
 return 1
}
sfo_runtime_config() {
 # Pin committed data for activation; unrelated savedeltas must stay unapplied.
 mkdir -p "$work/runtime" "$work/runtime-save"
 cp /etc/config/sfo "$work/runtime/sfo" || return 1
 SFO_SHELL_CONFIG="sfo_runtime_${work##*.}"
 cp "$work/runtime/sfo" "$work/runtime/$SFO_SHELL_CONFIG" || return 1
 export SFO_SHELL_CONFIG SFO_UCI_CONF_DIR="$work/runtime" SFO_UCI_SAVE_DIR="$work/runtime-save"
}
sfo_clear_runtime_config() { unset SFO_UCI_CONF_DIR SFO_UCI_SAVE_DIR SFO_SHELL_CONFIG; }
sfo_apply_state() {
 if [ "$1" = 0 ] && [ "$2" = 0 ]; then /etc/init.d/sfo stop
 else SFO_START_CLIENT="$1" SFO_START_SERVER="$2" /etc/init.d/sfo restart; fi
}
sfo_rollback_config() {
 # Preserve unrelated commits, even from tools that do not cooperate with our locks.
 sfo_lock_commit || return 1
 mkdir -p "$work/recovery" "$work/recovery-save"
 cp /etc/config/sfo "$work/recovery/sfo" || return 1
 if ! ucode "$scripts/config_rollback.uc" "$work/config" "$work/original" "$work/recovery" "$work/recovery-save"; then
  sfo_unlock_commit; return 1
 fi
 sfo_replace "$work/recovery/sfo"
 local result=$?
 sfo_unlock_commit
 return "$result"
}
sfo_ensure_resource_perms() {
 local r_root="${1:-/etc/sfo/resources/cn-ip}"
 local r_parent="${r_root%/*}" target="" f
 [ ! -d "$r_parent" ] || chmod 755 "$r_parent" || return 1
 [ ! -d "$r_root" ] || chmod 755 "$r_root" || return 1
 if [ -L "$r_root/current" ]; then
  target=$(readlink "$r_root/current" 2>/dev/null || true)
  case "$target" in ''|/*) ;; *) target="$r_root/$target";; esac
 elif [ -d "$r_root/current" ]; then
  target="$r_root/current"
 fi
 if [ -n "$target" ] && [ -d "$target" ]; then
  chmod 755 "$target" || return 1
  for f in "$target/rules.srs" "$target/addresses.json" "$target/version"; do
   [ ! -f "$f" ] || chmod 644 "$f" || return 1
  done
 fi
}
sfo_prune_resources() {
 local keep_current keep_previous entry base
 keep_current=$(readlink "$resource_root/current" 2>/dev/null || true)
 keep_previous=${1:-}
 for entry in "$resource_root"/* "$resource_root"/.publish.*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  base=${entry##*/}
  case "$base" in current|next|rollback) continue;; esac
  [ -z "$keep_current" ] || [ "$base" != "$keep_current" ] || continue
  [ -z "$keep_previous" ] || [ "$base" != "$keep_previous" ] || continue
  [ -d "$entry" ] && [ ! -L "$entry" ] || continue
  case "$base" in
   .publish.*) rm -rf "$entry";;
   *)
    if [ -f "$entry/rules.srs" ] && [ -f "$entry/addresses.json" ] && [ -f "$entry/version" ] &&
       [ "$(cat "$entry/version" 2>/dev/null || true)" = "$base" ]; then
     rm -rf "$entry"
    fi
    ;;
  esac
 done
}
sfo_publish_resource() {
 resource_root=/etc/sfo/resources/cn-ip
 sfo_ensure_resource_perms "$resource_root" || return 1
 [ -s "$work/resource/version" ] || return 0
 resource_after=$(cat "$work/resource/version")
 resource_before=$(readlink "$resource_root/current" 2>/dev/null || true)
 [ "$resource_before" != "$resource_after" ] || return 0
 mkdir -p "$resource_root"
 chmod 755 "${resource_root%/*}" "$resource_root" || return 1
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
 sfo_prune_resources "$resource_before"
}
sfo_restore_resource() {
 [ "$(readlink "$resource_root/current" 2>/dev/null || true)" = "$resource_after" ] || return 1
 if [ -n "$resource_before" ]; then
  rm -f "$resource_root/rollback"
  ln -s "$resource_before" "$resource_root/rollback"
  ucode -e 'import{rename}from"fs";if(!rename(ARGV[0],ARGV[1]))die("Cannot restore resource");' "$resource_root/rollback" "$resource_root/current"
 else rm -f "$resource_root/current"; fi
}
