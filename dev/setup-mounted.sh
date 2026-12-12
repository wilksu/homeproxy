#!/bin/sh
# Only prepare dependencies and SFO metadata; never build or start a proxy.
set -eu
attempt=0
until ubus list session >/dev/null 2>&1; do
 attempt=$((attempt + 1))
 [ "$attempt" -lt 60 ] || { echo 'rpcd did not start' >&2; exit 1; }
 sleep 1
done
if ! apk info -e curl bind-dig openssl-util flock libcap-bin >/dev/null 2>&1; then
 apk add curl bind-dig openssl-util flock libcap-bin
fi
[ -f /etc/config/sfo ] || cp /opt/sfo-dev/default-config /etc/config/sfo
mkdir -p /etc/sfo/resources
for file in /opt/sfo-dev/resources/*; do
 [ -e "/etc/sfo/resources/${file##*/}" ] || cp "$file" /etc/sfo/resources/
done
sh /opt/sfo-dev/uci-defaults/luci-sfo-fetch-group
sh /opt/sfo-dev/uci-defaults/luci-sfo-firewall
/etc/sfo/scripts/prepare.sh
gateway="$(ip -4 route show default | awk '/^default via / { print $3; exit }')"
if [ -n "$gateway" ]; then
 uci batch <<-EOF
set firewall.@defaults[0].flow_offloading=0
set firewall.@defaults[0].flow_offloading_hw=0
set firewall.sfo_dev_dashboard=rule
set firewall.sfo_dev_dashboard.name=Allow-Development-Web
set firewall.sfo_dev_dashboard.src=wan
set firewall.sfo_dev_dashboard.src_ip=$gateway
set firewall.sfo_dev_dashboard.proto=tcp
set firewall.sfo_dev_dashboard.dest_port='80 5334 5336 5337'
set firewall.sfo_dev_dashboard.target=ACCEPT
commit firewall
EOF
 fw4 reload
fi
rm -f /tmp/luci-indexcache*
rm -rf /tmp/luci-modulecache
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart
