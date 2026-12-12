#!/bin/sh
# Direct-only fixture for UI/API development. Does not install firewall rules.
set -eu
umask 077
ucode -e '
import { connect } from "ubus";
const services = connect().call("service", "list", { name: "sfo" });
if (type(services) !== "object") die("Unable to read SFO service state.");
if (length(keys(services.sfo?.instances || {})))
 die("Stop the existing SFO instances before starting the development fixture.");
'
mkdir -p /var/run/sfo
ucode -e '
import { readfile, writefile } from "fs";
const secret = trim(readfile("/etc/sfo/api.secret"));
writefile("/var/run/sfo/sing-box-c.json", sprintf("%.J", {
 log: { level: "warn", output: "/var/run/sfo/sing-box-c.log", timestamp: true },
 inbounds: [{ type: "mixed", tag: "mixed-in", listen: "127.0.0.1", listen_port: 5330 }],
 outbounds: [
  { type: "direct", tag: "direct-out" },
  { type: "direct", tag: "direct-alt" },
  { type: "selector", tag: "test-selector", outbounds: ["direct-out", "direct-alt"] }
 ],
 route: { final: "test-selector" },
 http_clients: [{ tag: "sfo-direct-http" }],
 experimental: { clash_api: { external_controller: "127.0.0.1:5334", secret } }
}));'
/usr/bin/sing-box check -c /var/run/sfo/sing-box-c.json
ubus call service set '{"name":"sfo","instances":{"sing-box-c":{"command":["/usr/bin/sing-box","run","-c","/var/run/sfo/sing-box-c.json"],"respawn":[3600,5,5],"stderr":true}}}'
echo 'SFO development: direct-only API fixture started (no transparent proxy).'
