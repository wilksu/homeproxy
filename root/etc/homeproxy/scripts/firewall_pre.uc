#!/usr/bin/ucode

'use strict';

import { writefile, unlink } from 'fs';
import { cursor } from 'uci';
import { isEmpty, RUN_DIR } from 'homeproxy';
import { effectiveCursor } from 'profile_model';

const cfgname = 'homeproxy';
const uci = effectiveCursor(cursor());
uci.load(cfgname);

const proxy_mode = uci.get(cfgname, 'config', 'proxy_mode') || 'redirect_tproxy';
let tun_name;
if (getenv('HP_START_CLIENT') !== '0' && uci.get(cfgname, 'config', 'enabled') === '1' && match(proxy_mode, /tun/))
 tun_name = uci.get(cfgname, 'infra', 'tun_name') || 'singtun0';

const server_enabled = uci.get(cfgname, 'server', 'enabled');

let forward = [],
    input = [];

if (tun_name) {
	push(forward, `oifname ${tun_name} counter accept comment "!${cfgname}: accept tun forward"`);
	push(input ,`iifname ${tun_name} counter accept comment "!${cfgname}: accept tun input"`);
}

if (getenv('HP_START_SERVER') !== '0' && server_enabled === '1') {
	uci.foreach(cfgname, 'server', (s) => {
		if (s.enabled !== '1' || s.firewall !== '1')
			return;

		let proto = s.network || '{ tcp, udp }';
		push(input, `meta l4proto ${proto} th dport ${s.port} counter accept comment "!${cfgname}: accept server ${s['.name']}"`);
	});
}

if (!isEmpty(forward))
	writefile(RUN_DIR + '/fw4_forward.nft', join('\n', forward) + '\n');
else
	unlink(RUN_DIR + '/fw4_forward.nft');

if (!isEmpty(input))
	writefile(RUN_DIR + '/fw4_input.nft', join('\n', input) + '\n');
else
	unlink(RUN_DIR + '/fw4_input.nft');
