/* SPDX-License-Identifier: GPL-2.0-only */
/* Resolve subscription and resource hosts with upstream DNS inside fetch GID bypass. */
'use strict';

import { access, glob, open, readfile, unlink } from 'fs';
import { connect } from 'ubus';
import { cursor } from 'uci';
import { executeCommand, shellQuote, RUN_DIR } from 'sfo';

function safeTrim(value) {
	return replace(replace(value || '', /^[ \t\r\n]+/, ''), /[ \t\r\n]+$/, '');
}

export function parseUrl(url) {
	const clean = replace(url || '', /#.*$/, '');
	const parts = match(clean, /^(https?):\/\/([^\/?#]+)(.*)$/i);
	if (!parts) return null;
	const scheme = lc(parts[1]);
	const authority = parts[2];
	const rest = parts[3] || '/';
	const hostport = replace(authority, /^.*@/, '');
	let host = null, port = null;
	if (substr(hostport, 0, 1) === '[') {
		const m6 = match(hostport, /^\[([^\]]+)\](:([0-9]+))?$/);
		if (!m6) return null;
		host = m6[1];
		port = m6[3];
	} else {
		const m4 = match(hostport, /^([^:]+)(:([0-9]+))?$/);
		if (!m4) return null;
		host = m4[1];
		port = m4[3];
	}
	return {
		url: clean,
		scheme,
		authority,
		host,
		port: port || (scheme === 'https' ? '443' : '80'),
		rest
	};
};

function isFakeIPBytes(bytes, fakeCidrs) {
	if (length(bytes) === 4) {
		if (bytes[0] === 198 && (bytes[1] === 18 || bytes[1] === 19)) return true;
	} else if (length(bytes) === 16) {
		let v4Mapped = true;
		for (let i = 0; i < 10; i++) if (bytes[i] !== 0) { v4Mapped = false; break; }
		if (v4Mapped && bytes[10] === 0xff && bytes[11] === 0xff) {
			if (bytes[12] === 198 && (bytes[13] === 18 || bytes[13] === 19)) return true;
		}
	}
	for (let cidr in fakeCidrs || []) {
		const parts = split(cidr, '/');
		const net = iptoarr(parts[0]);
		const prefix = int(parts[1]);
		if (!net || length(net) !== length(bytes) || prefix < 0 || prefix > length(net) * 8) continue;
		const fullBytes = int(prefix / 8), remBits = prefix % 8;
		let sameNet = true;
		for (let i = 0; i < fullBytes; i++) if (bytes[i] !== net[i]) { sameNet = false; break; }
		if (sameNet && remBits > 0) {
			const mask = (0xff << (8 - remBits)) & 0xff;
			if ((bytes[fullBytes] & mask) !== (net[fullBytes] & mask)) sameNet = false;
		}
		if (sameNet) return true;
	}
	return false;
}

function isUsableDirectIP(ip, fakeCidrs) {
	const bytes = iptoarr(ip);
	if (!bytes) return false;
	if (length(bytes) === 4) {
		if (bytes[0] === 0 || bytes[0] === 127) return false;
	} else if (length(bytes) === 16) {
		let zeroPrefix = true;
		for (let i = 0; i < 15; i++) if (bytes[i] !== 0) { zeroPrefix = false; break; }
		if (zeroPrefix && (bytes[15] === 0 || bytes[15] === 1)) return false;
		if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return false;
		let v4Mapped = true;
		for (let i = 0; i < 10; i++) if (bytes[i] !== 0) { v4Mapped = false; break; }
		if (v4Mapped && bytes[10] === 0xff && bytes[11] === 0xff && (bytes[12] === 0 || bytes[12] === 127))
			return false;
	} else {
		return false;
	}
	return !isFakeIPBytes(bytes, fakeCidrs);
}

function isUsableLocalIP(ip, allowIPv6, fakeCidrs) {
	const bytes = iptoarr(ip);
	if (!bytes) return false;
	if (length(bytes) === 4) {
		if (bytes[0] === 0) return false;
	} else if (length(bytes) === 16) {
		if (!allowIPv6) return false;
		let allZero = true;
		for (let i = 0; i < 16; i++) if (bytes[i] !== 0) { allZero = false; break; }
		if (allZero) return false;
		if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return false;
	} else {
		return false;
	}
	return !isFakeIPBytes(bytes, fakeCidrs);
}

function isUsableResolver(ip, allowIPv6) {
	const bytes = iptoarr(ip);
	if (!bytes) return false;
	if (length(bytes) === 16 && !allowIPv6) return false;
	return isUsableDirectIP(ip, null);
}

export function upstreamServers(uci, ipv6Support) {
	const allowIPv6 = ipv6Support === '1';
	const seen = {}, result = [];
	const pushServer = ip => {
		const candidate = safeTrim(ip);
		if (!candidate || seen[candidate] || !isUsableResolver(candidate, allowIPv6)) return;
		seen[candidate] = true;
		push(result, candidate);
	};

	const override = getenv('SFO_DIRECT_DNS');
	if (override) {
		for (let item in split(override, /[, \t\r\n]+/)) pushServer(item);
		if (length(result)) return result;
	}

	try {
		const bus = connect();
		const dump = bus?.call?.('network.interface', 'dump', {});
		const preferred = [], fallback = [];
		for (let iface in dump?.interface || []) {
			if (!iface?.up || iface.interface === 'loopback' || !length(iface['dns-server'])) continue;
			const hasDefault = length(filter(iface.route || [], r => r?.target === '0.0.0.0' || r?.target === '::')) > 0;
			for (let dns in iface['dns-server']) push(hasDefault ? preferred : fallback, dns);
		}
		for (let dns in [...preferred, ...fallback]) pushServer(dns);
	} catch (e) {}

	try {
		const autoResolv = readfile('/tmp/resolv.conf.d/resolv.conf.auto');
		if (autoResolv) {
			for (let line in split(autoResolv, '\n')) {
				const m = match(safeTrim(line), /^nameserver[ \t]+([^ \t#]+)/);
				if (m) pushServer(m[1]);
			}
		}
	} catch (e) {}

	if (uci) {
		try {
			const active = uci.get('sfo', 'config', 'active_policy');
			const chinaDns = active ? uci.get('sfo', active, 'china_dns_server') : null;
			if (chinaDns && iptoarr(chinaDns)) pushServer(chinaDns);
		} catch (e) {}
	}

	for (let ip in ['223.5.5.5', '119.29.29.29', '1.1.1.1']) pushServer(ip);
	return slice(result, 0, 4);
};

function normalizeName(name) {
	return lc(replace(safeTrim(name), /\.$/, ''));
}

function dnsmasqDomainMatches(pattern, target) {
	const clean = replace(replace(normalizeName(pattern), /^\.+/, ''), /\.+$/, '');
	if (!clean) return false;
	if (target === clean) return true;
	const suffix = '.' + clean;
	return length(target) > length(suffix) && substr(target, length(target) - length(suffix)) === suffix;
}

function localHostFiles(opts) {
	const raw = opts.hostsFiles ?? getenv('SFO_DIRECT_HOSTS');
	if (raw !== null && raw !== '')
		return type(raw) === 'array' ? raw : filter(split(raw, /[:,]+/), length);
	return ['/etc/hosts', ...(glob('/tmp/hosts/*') || [])];
}

export function resolveLocalHost(host, options) {
	const opts = options || {};
	const target = normalizeName(host);
	if (!target) return [];
	const allowIPv6 = opts.ipv6Support === '1';
	const ips = [], seen = {};
	const addIP = candidate => {
		const c = safeTrim(candidate);
		if (!c || seen[c] || !isUsableLocalIP(c, allowIPv6, opts.fakeCidrs)) return;
		seen[c] = true;
		push(ips, c);
	};

	for (let path in localHostFiles(opts)) {
		let content = null;
		try { content = readfile(path); } catch (e) {}
		if (!content) continue;
		for (let line in split(content, '\n')) {
			const body = safeTrim(replace(line, /#.*$/, ''));
			if (!body) continue;
			const tokens = filter(split(body, /[ \t]+/), length);
			if (length(tokens) < 2 || !isUsableLocalIP(tokens[0], allowIPv6, opts.fakeCidrs)) continue;
			for (let i = 1; i < length(tokens); i++)
				if (normalizeName(tokens[i]) === target) { addIP(tokens[0]); break; }
		}
	}

	let localDomain = null;
	const dhcpDir = opts.dhcpConfDir ?? getenv('SFO_DHCP_CONF_DIR');
	const useSystemDhcp = dhcpDir !== null || (!getenv('SFO_TEST_UCI') && !getenv('SFO_TEST_LIVE_CONFIG'));
	if (useSystemDhcp) {
		try {
			const d = cursor(dhcpDir || null);
			if (d && d.load('dhcp')) {
				localDomain = normalizeName(d.get('dhcp', '@dnsmasq[0]', 'domain') || '');
				const matchName = name => {
					const n = normalizeName(name);
					if (!n) return false;
					if (n === target) return true;
					return localDomain && index(n, '.') < 0 && (n + '.' + localDomain) === target;
				};
				d.foreach('dhcp', 'domain', s => { if (matchName(s.name) && s.ip) addIP(s.ip); });
				d.foreach('dhcp', 'host', s => { if (matchName(s.name) && s.ip) addIP(s.ip); });
				d.foreach('dhcp', 'dnsmasq', s => {
					const list = type(s.address) === 'array' ? s.address : (s.address ? [s.address] : []);
					for (let entry in list) {
						const parts = split(safeTrim(entry), '/');
						if (length(parts) < 3) continue;
						const ip = parts[length(parts) - 1];
						for (let idx = 1; idx < length(parts) - 1; idx++)
							if (dnsmasqDomainMatches(parts[idx], target)) { addIP(ip); break; }
					}
				});
			}
		} catch (e) {}
	}

	const leasesPath = opts.leasesFile ?? getenv('SFO_DIRECT_LEASES') ?? '/tmp/dhcp.leases';
	if (leasesPath) {
		let leases = null;
		try { leases = readfile(leasesPath); } catch (e) {}
		if (leases) {
			for (let line in split(leases, '\n')) {
				const cols = filter(split(safeTrim(line), /[ \t]+/), length);
				if (length(cols) < 4 || cols[3] === '*') continue;
				const leaseName = normalizeName(cols[3]);
				if (leaseName === target || (localDomain && index(leaseName, '.') < 0 && (leaseName + '.' + localDomain) === target))
					addIP(cols[2]);
			}
		}
	}

	const confPath = opts.dnsmasqConf ?? getenv('SFO_DIRECT_DNSMASQ_CONF') ?? '/etc/dnsmasq.conf';
	if (confPath) {
		let conf = null;
		try { conf = readfile(confPath); } catch (e) {}
		if (conf) {
			for (let line in split(conf, '\n')) {
				const body = safeTrim(replace(line, /#.*$/, ''));
				if (!body) continue;
				const am = match(body, /^address=(.+)$/);
				if (am) {
					const parts = split(safeTrim(am[1]), '/');
					if (length(parts) >= 3) {
						const ip = parts[length(parts) - 1];
						for (let idx = 1; idx < length(parts) - 1; idx++)
							if (dnsmasqDomainMatches(parts[idx], target)) { addIP(ip); break; }
					}
					continue;
				}
				const hm = match(body, /^host-record=(.+)$/);
				if (hm) {
					const parts = map(split(hm[1], ','), safeTrim);
					let matched = false;
					for (let item in parts) {
						if (iptoarr(item)) { if (matched) addIP(item); }
						else if (normalizeName(item) === target) matched = true;
					}
				}
			}
		}
	}

	return ips;
};

export function resolveDirectHost(host, options) {
	if (!host) return { error: 'Missing host' };
	if (host === 'localhost' || iptoarr(host)) return { literal: true, ips: [] };
	if (!match(host, /^[a-zA-Z0-9._-]+$/)) return { error: 'Invalid host: ' + host };

	const opts = options || {};
	const localIPs = resolveLocalHost(host, opts);
	if (length(localIPs)) return { literal: false, ips: localIPs };

	const launcher = (opts.launcher === false || opts.launcher === '') ? [] : [opts.launcher || '/etc/sfo/scripts/direct_fetch.sh'];
	const digBin = opts.dig || '/usr/bin/dig';
	const servers = opts.servers || upstreamServers(opts.uci, opts.ipv6Support);
	const recordTypes = opts.ipv6Support === '1' ? ['A', 'AAAA'] : ['A'];
	const ips = [], seen = {};

	for (let server in servers) {
		for (let rr in recordTypes) {
			const cmd = join(' ', map([...launcher, digBin, '+time=2', '+tries=1', '+short', '@' + server, host, rr], shellQuote));
			const res = executeCommand(cmd);
			if (res.exitcode !== 0 || !res.stdout) continue;
			for (let line in split(res.stdout, '\n')) {
				const candidate = safeTrim(line);
				if (!candidate || seen[candidate]) continue;
				const bytes = iptoarr(candidate);
				if (!bytes || (length(bytes) === 16 && opts.ipv6Support !== '1')) continue;
				if (!isUsableDirectIP(candidate, opts.fakeCidrs)) continue;
				seen[candidate] = true;
				push(ips, candidate);
			}
		}
		if (length(ips)) return { literal: false, ips };
	}
	return { error: sprintf('Failed to resolve host %s via direct upstream DNS', host) };
};

function resolveRedirectTarget(current, location) {
	const loc = replace(safeTrim(location), /#.*$/, '');
	if (!loc) return null;
	if (match(loc, /^https?:\/\//i)) return loc;
	if (substr(loc, 0, 2) === '//') return current.scheme + ':' + loc;
	const base = current.scheme + '://' + current.authority;
	if (substr(loc, 0, 1) === '/') return base + loc;
	const pathOnly = replace(current.rest, /[?#].*$/, '') || '/';
	if (substr(loc, 0, 1) === '?') return base + pathOnly + loc;
	const dir = replace(pathOnly, /[^\/]*$/, '') || '/';
	return base + dir + loc;
}

function parseRedirectLocation(headerPath) {
	let content = null;
	try { content = readfile(headerPath); } catch (e) {}
	if (!content) return null;
	for (let line in split(content, /\r?\n/)) {
		const m = match(line, /^location:[ \t]*(.+)$/i);
		if (m) return safeTrim(m[1]);
	}
	return null;
}

export function directFetch(url, options) {
	const opts = options || {};
	const maxRedirects = opts.maxRedirects ?? 5;
	const launcher = (opts.launcher === false || opts.launcher === '') ? [] : [opts.launcher || '/etc/sfo/scripts/direct_fetch.sh'];
	const curlBin = opts.curl || '/usr/bin/curl';
	const proto = opts.httpsOnly ? '=https' : '=http,https';
	const runDir = opts.runDir || (getenv('SFO_OUTPUT_DIR') || '/var/run/sfo');
	const hdrDir = access(runDir, 'w') ? runDir : '/tmp';
	let currentUrl = url;

	for (let hop = 0; hop <= maxRedirects; hop++) {
		const parsed = parseUrl(currentUrl);
		if (!parsed || (opts.httpsOnly && parsed.scheme !== 'https'))
			return { exitcode: 1, status: '000', stdout: '', stderr: 'Disallowed URL or scheme during direct fetch', truncated: false };

		const resolved = resolveDirectHost(parsed.host, opts);
		if (resolved.error)
			return { exitcode: 6, status: '000', stdout: '', stderr: resolved.error, truncated: false };

		const resolveArgs = length(resolved.ips)
			? ['--resolve', parsed.host + ':' + parsed.port + ':' + join(',', resolved.ips)]
			: [];
		const extraArgs = [...(opts.curlArgs || [])];
		if (opts.userAgent) { push(extraArgs, '--user-agent'); push(extraArgs, opts.userAgent); }
		if (opts.maxTime) { push(extraArgs, '--max-time'); push(extraArgs, '' + opts.maxTime); }
		if (opts.maxFilesize) { push(extraArgs, '--max-filesize'); push(extraArgs, '' + opts.maxFilesize); }
		if (opts.outputFile) { push(extraArgs, '-o'); push(extraArgs, opts.outputFile); }

		const hdrPath = sprintf('%s/.direct-hdr-%d-%d.txt', hdrDir, hop, time());
		const args = [
			...launcher, curlBin, '--fail', '--silent', '--show-error', '--noproxy', '*',
			'--proto', proto, '--write-out', '\n%{http_code}',
			'-D', hdrPath, ...extraArgs, ...resolveArgs, parsed.url
		];
		const res = executeCommand(join(' ', map(args, shellQuote)));
		const location = parseRedirectLocation(hdrPath);
		try { unlink(hdrPath); } catch (e) {}

		if (res.truncated)
			return { exitcode: res.exitcode, status: '000', stdout: res.stdout, stderr: res.stderr, truncated: true };

		const status = match(res.stdout || '', /\n([0-9]{3})$/)?.[1] || '000';
		if (res.exitcode === 0 && match(status, /^30[12378]$/)) {
			if (hop === maxRedirects) {
				if (opts.outputFile) try { unlink(opts.outputFile); } catch (e) {}
				return { exitcode: 47, status, stdout: '', stderr: 'Maximum redirects exceeded', truncated: false };
			}
			const nextUrl = location ? resolveRedirectTarget(parsed, location) : null;
			if (!nextUrl) {
				if (opts.outputFile) try { unlink(opts.outputFile); } catch (e) {}
				return { exitcode: 1, status, stdout: '', stderr: 'Missing redirect Location header', truncated: false };
			}
			currentUrl = nextUrl;
			continue;
		}
		if (res.exitcode !== 0 && opts.outputFile) try { unlink(opts.outputFile); } catch (e) {}
		return { exitcode: res.exitcode, status, stdout: res.stdout, stderr: res.stderr, truncated: false };
	}
};
