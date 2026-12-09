#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
/* One native policy pipeline for built-in and custom routing. */
'use strict';
import { writefile } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import { nodeModel } from 'node_model';
import { policyFor } from 'policy';
import { tailscaleEndpoint } from 'tailscale';
import { routerInbounds, routerRules } from 'router';
import { clashApi, nativeApi, natOptions, directOverrides } from 'config114';
import { isEmpty, strToBool, strToInt, strToTime, removeBlankAttrs, RUN_DIR } from 'homeproxy';
const uci = cursor(getenv('HP_UCI_CONF_DIR') || '/etc/config', getenv('HP_UCI_SAVE_DIR') || '/tmp/.uci');
const uciconfig = 'homeproxy';
uci.load(uciconfig);
const model = nodeModel(uci);
const proxy_mode = uci.get(uciconfig, 'config', 'proxy_mode') || 'redirect_tproxy';
// Marks protect core-created connections in every interception backend.
const self_mark = uci.get(uciconfig, 'infra', 'self_mark') || '100';
function parse_port(strport) {
	if (type(strport) !== 'array' || isEmpty(strport))
		return null;

	let ports = [];
	for (let i in strport)
		push(ports, int(i));

	return ports;

}

function get_resolver(tag) { return tag; }

function dialOptions(node) {
	const resolver = node.node_domain_resolver || 'default-dns';
	return {
		bind_interface: node.node_bind_interface,
		domain_resolver: node.node_domain_resolver || node.node_domain_strategy
			? { server: get_resolver(resolver), strategy: node.node_domain_strategy } : null,
		detour: node.node_detour ? 'cfg-' + node.node_detour + '-out' : null
	};
}

function generate_endpoint(node) {
	if (node?.type === 'tailscale') return { ...tailscaleEndpoint(node, self_mark), ...dialOptions(node) };
	if (type(node) !== 'object' || isEmpty(node))
		return null;

	const endpoint = {
		type: node.type,
		tag: 'cfg-' + node['.name'] + '-out',
		address: node.wireguard_local_address,
		mtu: strToInt(node.wireguard_mtu),
		private_key: node.wireguard_private_key,
		peers: (node.type === 'wireguard') ? [
			{
				address: node.address,
				port: strToInt(node.port),
				allowed_ips: [
					'0.0.0.0/0',
					'::/0'
				],
				persistent_keepalive_interval: strToInt(node.wireguard_persistent_keepalive_interval),
				public_key: node.wireguard_peer_public_key,
				pre_shared_key: node.wireguard_pre_shared_key,
				reserved: parse_port(node.wireguard_reserved),
			}
		] : null,
		system: (node.type === 'wireguard') ? false : null,
		...natOptions(node),
		...dialOptions(node),
		routing_mark: strToInt(self_mark),
		tcp_fast_open: strToBool(node.tcp_fast_open),
		tcp_multi_path: strToBool(node.tcp_multi_path),
		udp_fragment: node.udp_fragment === '0' ? false : strToBool(node.udp_fragment)
	};

	return endpoint;
}

function generate_outbound(node) {
	if (node?.type === 'block')
		return { type: 'block' };
	if (node?.type in ['selector','urltest']) {
		const group={type:node.type,tag:'cfg-'+node['.name']+'-out',outbounds:map(node.group_nodes || [],id=>'cfg-'+id+'-out'),interrupt_exist_connections:strToBool(node.group_interrupt_exist_connections)};
		if(node.type==='selector')group.default=node.group_default ? 'cfg-'+node.group_default+'-out' : null;
		else {group.url=node.group_url;group.interval=strToTime(node.group_interval);group.tolerance=strToInt(node.group_tolerance);group.idle_timeout=strToTime(node.group_idle_timeout);}
		return group;
	}

	if (type(node) !== 'object' || isEmpty(node))
		return null;

	const outbound = {
		type: node.type,
		tag: 'cfg-' + node['.name'] + '-out',
		routing_mark: strToInt(node.node_routing_mark || self_mark),
		...dialOptions(node),

		server: node.address,
		server_port: strToInt(node.port),
		/* Hysteria(2) */
		server_ports: node.hysteria_hopping_port,

		username: (node.type !== 'ssh') ? node.username : null,
		user: (node.type === 'ssh') ? node.username : null,
		password: node.password,

		/* Direct */
		override_address: node.override_address,
		override_port: strToInt(node.override_port),
		proxy_protocol: strToInt(node.proxy_protocol),
		/* AnyTLS */
		idle_session_check_interval: strToTime(node.anytls_idle_session_check_interval),
		idle_session_timeout: strToTime(node.anytls_idle_session_timeout),
		min_idle_session: strToInt(node.anytls_min_idle_session),
		/* Hysteria (2) */
		hop_interval: strToTime(node.hysteria_hop_interval),
		hop_interval_max: strToTime(node.hysteria_hop_interval_max),
		disable_chrome_parrot: node.type === 'hysteria2' ? strToBool(node.hysteria_disable_chrome_parrot) : null,
		bbr_profile: node.type === 'hysteria2' ? node.hysteria_bbr_profile : null,
		up_mbps: strToInt(node.hysteria_up_mbps),
		down_mbps: strToInt(node.hysteria_down_mbps),
		obfs: node.hysteria_obfs_type ? {
			type: node.hysteria_obfs_type,
			password: node.hysteria_obfs_password,
			min_packet_size: node.hysteria_obfs_type === 'gecko' ? strToInt(node.hysteria_obfs_min_packet_size) : null,
			max_packet_size: node.hysteria_obfs_type === 'gecko' ? strToInt(node.hysteria_obfs_max_packet_size) : null
		} : node.hysteria_obfs_password,
		auth: (node.hysteria_auth_type === 'base64') ? node.hysteria_auth_payload : null,
		auth_str: (node.hysteria_auth_type === 'string') ? node.hysteria_auth_payload : null,
		recv_window_conn: strToInt(node.hysteria_recv_window_conn),
		recv_window: strToInt(node.hysteria_revc_window),
		disable_mtu_discovery: strToBool(node.hysteria_disable_mtu_discovery),
		/* Shadowsocks */
		method: node.shadowsocks_encrypt_method,
		network: node.type === 'shadowsocks' ? node.shadowsocks_network : null,
		plugin: node.shadowsocks_plugin,
		plugin_opts: node.shadowsocks_plugin_opts,
		/* ShadowTLS / Socks */
		version: (node.type === 'shadowtls') ? strToInt(node.shadowtls_version) : ((node.type === 'socks') ? node.socks_version : null),
		/* SSH */
		client_version: node.ssh_client_version,
		host_key: node.ssh_host_key,
		host_key_algorithms: node.ssh_host_key_algo,
		private_key: node.ssh_priv_key,
		private_key_passphrase: node.ssh_priv_key_pp,
		/* Tuic */
		uuid: node.uuid,
		congestion_control: node.tuic_congestion_control,
		udp_relay_mode: node.tuic_udp_relay_mode,
		udp_over_stream: strToBool(node.tuic_udp_over_stream),
		zero_rtt_handshake: strToBool(node.tuic_enable_zero_rtt),
		heartbeat: strToTime(node.tuic_heartbeat),
		/* VLESS / VMess */
		flow: node.vless_flow,
		alter_id: strToInt(node.vmess_alterid),
		security: node.vmess_encrypt,
		global_padding: strToBool(node.vmess_global_padding),
		authenticated_length: strToBool(node.vmess_authenticated_length),
		packet_encoding: node.packet_encoding,

		multiplex: (node.multiplex === '1') ? {
			enabled: true,
			protocol: node.multiplex_protocol,
			max_connections: strToInt(node.multiplex_max_connections),
			min_streams: strToInt(node.multiplex_min_streams),
			max_streams: strToInt(node.multiplex_max_streams),
			padding: strToBool(node.multiplex_padding),
			brutal: (node.multiplex_brutal === '1') ? {
				enabled: true,
				up_mbps: strToInt(node.multiplex_brutal_up),
				down_mbps: strToInt(node.multiplex_brutal_down)
			} : null
		} : null,
		tls: (node.tls === '1') ? {
			enabled: true,
			server_name: node.tls_sni,
			insecure: strToBool(node.tls_insecure),
			alpn: node.tls_alpn,
			min_version: node.tls_min_version,
			max_version: node.tls_max_version,
			cipher_suites: node.tls_cipher_suites,
			certificate_path: node.tls_cert_path,
			handshake_timeout: strToTime(node.tls_handshake_timeout),
			certificate_public_key_sha256: node.tls_certificate_public_key_sha256,
			ech: (node.tls_ech === '1') ? {
				enabled: true,
				config: node.tls_ech_config,
				config_path: node.tls_ech_config_path
			} : null,
			utls: !isEmpty(node.tls_utls) ? {
				enabled: true,
				fingerprint: node.tls_utls
			} : null,
			reality: (node.tls_reality === '1') ? {
				enabled: true,
				public_key: node.tls_reality_public_key,
				short_id: node.tls_reality_short_id
			} : null
		} : null,
		transport: !isEmpty(node.transport) ? {
			type: node.transport,
			host: node.http_host || node.httpupgrade_host,
			path: node.http_path || node.ws_path,
			headers: node.ws_host ? {
				Host: node.ws_host
			} : null,
			method: node.http_method,
			max_early_data: strToInt(node.websocket_early_data),
			early_data_header_name: node.websocket_early_data_header,
			service_name: node.grpc_servicename,
			idle_timeout: strToTime(node.http_idle_timeout),
			ping_timeout: strToTime(node.http_ping_timeout),
			permit_without_stream: strToBool(node.grpc_permit_without_stream)
		} : null,
		udp_over_tcp: (node.udp_over_tcp === '1') ? {
			enabled: true,
			version: strToInt(node.udp_over_tcp_version)
		} : null,
		tcp_fast_open: strToBool(node.tcp_fast_open),
		tcp_multi_path: strToBool(node.tcp_multi_path),
		udp_fragment: node.udp_fragment === '0' ? false : strToBool(node.udp_fragment)
	};

	return outbound;
}

const selected = policyFor(uci);
const config = selected.policy;
const log_level = uci.get(uciconfig, 'config', 'log_level') || 'warn';
config.log = { level: log_level, output: RUN_DIR + '/sing-box-c.log', timestamp: true };
config.inbounds = routerInbounds(uci);
config.route.rules = [...routerRules(uci.get(uciconfig, 'config', 'sniff') !== '0'), ...(config.route.rules || [])];
const bound = uci.get(uciconfig, 'control', 'bind_interface');
if (bound) {
 if (config.route.default_interface || config.route.auto_detect_interface !== null)
  die('Configure the default egress interface in interception settings only');
 config.route.default_interface = bound;
} else if (!config.route.default_interface && config.route.auto_detect_interface === null) {
 config.route.auto_detect_interface = true;
}
config.outbounds = [{ type: 'direct', tag: 'direct-out', routing_mark: int(self_mark) }];
config.endpoints = [];
const loaded = {};
function includeNode(id, tag) {
 const actual = tag || 'cfg-' + id + '-out';
 if (loaded[actual]) return;
 const node = model.validate(id);
 loaded[actual] = true;
 for (let dep in [...(node.group_nodes || []), ...(node.node_detour ? [node.node_detour] : [])]) includeNode(dep);
 const endpoint = node.type in ['wireguard', 'tailscale'];
 const object = removeBlankAttrs(endpoint ? generate_endpoint(node) : generate_outbound(node));
 object.tag = actual;
 push(endpoint ? config.endpoints : config.outbounds, object);
}
const references = {};
function referencesIn(value, key, parent) {
 if (type(value) === 'string' && (key in ['outbound', 'detour'] || key === 'final' && parent === 'route')) {
  if (value === 'main-out') references[value] = true;
  const id = match(value, /^cfg-(.+)-out$/)?.[1];
  if (id) references[value] = id;
 } else if (type(value) === 'array') {
  for (let item in value) referencesIn(item, key, parent);
 } else if (type(value) === 'object') {
  for (let child in keys(value)) referencesIn(value[child], child, key);
 }
}
referencesIn(config);
if (references['main-out']) {
 const main = uci.get(uciconfig, 'config', 'main_node');
 if (!main || main === 'nil') die('Select a proxy node for main-out');
 includeNode(main, 'main-out');
}
for (let tag in keys(references)) if (tag !== 'main-out') includeNode(references[tag]);
for (let outbound in [...config.outbounds, ...config.endpoints]) {
 const resolver = outbound.domain_resolver?.server;
 if (resolver && !length(filter(config.dns.servers || [], server => server.tag === resolver)))
  die('Node DNS resolver is missing from native policy: ' + resolver);
}
if (!length(config.endpoints)) delete config.endpoints;
const ubus = connect();
const address = ubus.call('network.interface.lan', 'status', {})?.['ipv4-address']?.[0]?.address;
const clash = clashApi(uci, 'client', address);
const grpc = nativeApi(uci, 'client', address);
// Persistent rule-set caches survive container/router restarts.
config.experimental = { cache_file: { enabled: true, path: '/etc/homeproxy/cache/client.db' } };
if (length(filter(config.dns.servers || [], server => server.type === 'fakeip')))
 config.experimental.cache_file.store_fakeip = true;
if (clash) config.experimental.clash_api = removeBlankAttrs(clash);
if (grpc) config.services = [removeBlankAttrs(grpc)];
if (grpc?.dashboard?.enabled) {
 config.http_clients ??= [];
 push(config.http_clients, { tag: 'hp-dashboard-http', detour: config.route.final });
}
directOverrides(config);
const outputDir = getenv('HP_OUTPUT_DIR') || RUN_DIR;
system('mkdir -p ' + outputDir);
// Native policy fields, including false, empty arrays and nested logical rules,
// are preserved verbatim. Only generated node objects are normalized.
writefile(outputDir + '/sing-box-c.json', sprintf('%.J\n', config));
