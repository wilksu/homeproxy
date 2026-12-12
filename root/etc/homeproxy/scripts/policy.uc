/* SPDX-License-Identifier: GPL-2.0-only */
/* Native routing policies. Presets and custom profiles share this model. */
import { HP_DIR } from 'homeproxy';

export const profiles = ['global', 'gfwlist', 'bypass_mainland_china', 'proxy_mainland_china', 'custom'];
export function outboundReferences(policy) {
	const found = {};
	function visit(value, key, parent) {
		if (key in ['outbound', 'detour', 'download_detour'] || key === 'final' && parent === 'route') {
   if(value===null)return;
   if(type(value)!=='string' || !length(trim(value)))die('Invalid outbound reference');
   found[value]=true;
  }
		else if (type(value) === 'array') for (let entry in value) visit(entry, key, parent);
		else if (type(value) === 'object') for (let child in keys(value)) visit(value[child], child, key);
	}
	visit(policy);
	return keys(found);
};
export function emptyPolicy() {
	return {
		dns: { servers: [{ type: 'udp', tag: 'default-dns', server: '223.5.5.5', detour: 'direct-out' }], rules: [], final: 'default-dns', reverse_mapping: true },
		route: { rules: [], rule_set: [], final: 'direct-out', default_domain_resolver: 'default-dns' }
	};
};

function dnsServer(address, tag, detour) {
 if (!match(address, /:\/\//)) {
  const bareIPv6 = index(address, ':') >= 0 && index(address, '[') !== 0 && !match(address, /^[^:]+:[0-9]+$/);
  address = 'udp://' + (bareIPv6 ? '[' + address + ']' : address);
 }
 const m = match(address, /^([a-z]+):\/\/(\[[^\]]+\]|[^\/:]+)(:([0-9]+))?(\/.*)?$/);
 if (!m || !(m[1] in ['udp', 'tcp', 'tls', 'https'])) die('Invalid DNS server address');
 const server = { type: m[1], tag, server: replace(m[2], /^\[|\]$/g, ''), detour };
 if (m[4]) { server.server_port = int(m[4]); if (server.server_port < 1 || server.server_port > 65535) die('Invalid DNS port'); }
 if (m[1] === 'https') server.path = m[5] || '/dns-query';
 return server;
}

export function policyFor(uci, selected, parameters, record) {
 // Preview overrides are local values only: never stage or commit UCI changes.
 parameters ??= {};
 if (type(parameters) !== 'object') die('Invalid preview parameters');
 for (let key in keys(parameters)) {
  if (!(key in ['dns_server', 'china_dns_server'])) die('Unknown preview parameter: ' + key);
  if (type(parameters[key]) !== 'string' || !length(trim(parameters[key])) || length(parameters[key]) > 2048)
   die('Invalid DNS preview parameter: ' + key);
 }
 record ??= uci.get_all('homeproxy',uci.get('homeproxy','config','active_policy'));
 if(record?.['.type'] !== 'policy_profile' && !record?.template)die('Policy profile is missing');
 const dnsParameter = key => parameters[key] !== null ? trim(parameters[key]) : record[key];
	const profile = selected || record.template;
	if (!(profile in profiles)) die('Unknown routing policy: ' + profile);
	let policy;
	if (profile === 'custom') {
		const source = record.native;
		try { policy = source ? json(source) : emptyPolicy(); }
		catch (e) { die('Custom policy is not valid JSON: ' + e); }
	} else {
		policy = emptyPolicy();
		policy.dns.servers = [
			dnsServer(dnsParameter('china_dns_server') || '223.5.5.5', 'default-dns', 'direct-out'),
			dnsServer(dnsParameter('dns_server') || 'https://1.1.1.1/dns-query', 'proxy-dns', 'main-out')
		];
		policy.dns.final = profile in ['global', 'bypass_mainland_china'] ? 'proxy-dns' : 'default-dns';
		policy.route.final = profile in ['global', 'bypass_mainland_china'] ? 'main-out' : 'direct-out';
		if (profile !== 'global') {
			const gfw = profile === 'gfwlist';
			const tag = gfw ? 'gfw-domain' : 'cn-domain';
			policy.route.rule_set = [{ type: 'remote', tag, format: 'binary',
				url: 'https://raw.githubusercontent.com/2dust/sing-box-rules/rule-set-geosite/geosite-' + (gfw ? 'gfw' : 'geolocation-cn') + '.srs',
				initial_path: HP_DIR + '/resources/geosite-' + (gfw ? 'gfw' : 'geolocation-cn') + '.srs',
				http_client: 'rule-download', update_interval: '1d' }];
			const outbound = profile === 'bypass_mainland_china' ? 'direct-out' : 'main-out';
			policy.route.rules = [{ rule_set: tag, action: 'route', outbound }];
			policy.dns.rules = [{ rule_set: tag, action: 'route', server: outbound === 'main-out' ? 'proxy-dns' : 'default-dns' }];
			policy.http_clients = [{ tag: 'rule-download', detour: 'main-out' }];
			if (!gfw) {
				push(policy.route.rule_set, { type: 'local', tag: 'cn-ip', format: 'binary', path: HP_DIR + '/resources/cn-ip/current/rules.srs' });
				push(policy.route.rules, { rule_set: 'cn-ip', action: 'route', outbound });
			}
		}
	}
	if (type(policy) !== 'object') die('Native policy must be an object');
	for (let key in keys(policy))
		if (!(key in ['route', 'dns', 'http_clients'])) die('Policy cannot own router configuration section: ' + key);
	for (let key in ['route', 'dns'])
		if (type(policy[key]) !== 'object') die('Native policy requires an object: ' + key);
	for (let entry in [['route', 'rules'], ['route', 'rule_set'], ['dns', 'servers'], ['dns', 'rules']])
		if (policy[entry[0]][entry[1]] !== null && type(policy[entry[0]][entry[1]]) !== 'array')
			die(entry[0] + '.' + entry[1] + ' must be an array');
	if (type(policy.route.final)!=='string' || !length(trim(policy.route.final)) || type(policy.dns.final)!=='string' || !length(trim(policy.dns.final))) die('Native policy requires route.final and dns.final');
	return { profile, readonly: profile !== 'custom', policy };
};

export function requiresChinaIP(uci) {
	const id = uci.get('homeproxy', 'config', 'active_policy');
	const profile = uci.get('homeproxy',id,'template');
	if(id && profile === 'custom') {
	 const p=json(uci.get('homeproxy',id,'native') || '{}');
	 if(length(filter(p.route?.rule_set || [],r=>r.type === 'local' && r.path === HP_DIR + '/resources/cn-ip/current/rules.srs')))return true;
	}
	return profile in ['bypass_mainland_china', 'proxy_mainland_china'] || uci.get('homeproxy', 'control', 'bypass_cn_traffic') === '1';
};
