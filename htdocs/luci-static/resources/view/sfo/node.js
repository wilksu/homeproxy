/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2022-2025 ImmortalWrt.org
 */

'use strict';
'require form';
'require fs';
'require rpc';
'require uci';
'require ui';
'require view';

'require sfo as sfo';
'require tools.widgets as widgets';

const callClientUpdate = rpc.declare({
	object: 'luci.sfo',
	method: 'client_update',
	params: ['request'],
	expect: { '': {} }
});

function deleteNodes(ids, options = {}) {
	return callClientUpdate({
		operation: 'delete_nodes',
		ids,
		allow_inactive: !!options.allow_inactive,
		...(options.confirmed_inactive ? { confirmed_inactive: options.confirmed_inactive } : {})
	}).then(result => {
		if (result?.error) {
			const error = new Error(result.error);
			if (result.code) error.code = result.code;
			if (Array.isArray(result.inactive_references))
				error.inactive_references = result.inactive_references;
			throw error;
		}
		return result;
	});
}

function runSubscriptionUpdate(hash) {
 return fs.exec_direct('/etc/sfo/scripts/update_subscriptions_ui.sh', hash ? [hash] : [], 'json').then(result => {
  if (result?.code !== 0)
   throw new Error(_('Subscription update failed. Check the SFO log for details.'));
 });
}

// Shared by individual deletion and subscription bulk removal.
function nodeReferences(sections, deleted, inactiveOnly = false) {
 const active=sections.find(s=>s['.name']==='config')?.active_policy;
 const removing = new Set(deleted);
 const fields = {
  policy_profile: ['main_node'],
  node: ['group_nodes','group_default','node_detour']
 };
 const references = [];
 for (const section of sections) {
  if (removing.has(section['.name'])) continue;
  if(section['.type']==='policy_profile'){if((section['.name']===active)===inactiveOnly)continue;}else if(inactiveOnly)continue;
  if (section['.type'] === 'policy_profile' && section.native) {
   try {
    const visit = (value, key, parent) => {
     if (typeof value === 'string' && (['outbound', 'detour', 'download_detour'].includes(key) || key === 'final' && parent === 'route')) {
      const id = value.match(/^cfg-(.+)-out$/)?.[1];
      if (removing.has(id)) references.push((section.label || section['.name']) + ' · native');
     } else if (Array.isArray(value)) value.forEach(item => visit(item, key, parent));
     else if (value && typeof value === 'object') Object.entries(value).forEach(([child, item]) => visit(item, child, key));
    };
    visit(JSON.parse(section.native));
   } catch (error) { references.push(_('Repair the custom policy JSON before deleting nodes.')); }
  }
  for (const field of fields[section['.type']] || []) {
   const value = section[field];
   for (const id of Array.isArray(value) ? value : [value]) {
    if (removing.has(id)) references.push(`${section.label || section['.name']} · ${field}`);
   }
  }
 }
 return [...new Set(references)];
}

function showInactiveRemovalModal(affected, remove, cancel) {
 return ui.showModal(_('Remove nodes used by inactive profiles?'),[
  E('p',{},_('These inactive profiles will keep their original node IDs and require rebinding before activation:')),
  E('ul',{},affected.map(label=>E('li',{},label))),
  E('div',{class:'right'},[E('button',{type:'button',class:'btn cbi-button',click:()=>{ui.hideModal();cancel?.();}},_('Cancel')),
   E('button',{type:'button',class:'btn cbi-button cbi-button-negative',click:()=>{ui.hideModal();return remove();}},_('Delete'))])]);
}

function confirmInactiveRemoval(sections,ids,remove,cancel) {
 const affected=nodeReferences(sections,ids,true);
 if(!affected.length)return remove();
 return showInactiveRemovalModal(affected,remove,cancel);
}

function deleteNodesWithConfirmation(ids, onDeleted, onError, confirmedInactive = null) {
 return deleteNodes(ids, confirmedInactive ? { allow_inactive: true, confirmed_inactive: confirmedInactive } : { allow_inactive: false })
  .then(onDeleted, err => {
   if (err?.code === 'inactive_references' && Array.isArray(err.inactive_references) && err.inactive_references.length) {
    const latest = err.inactive_references;
    return new Promise((resolve, reject) => {
     showInactiveRemovalModal(latest, () =>
      deleteNodesWithConfirmation(ids, onDeleted, onError, latest).then(resolve, reject),
      () => resolve({ cancelled: true }));
    });
   }
   return onError(err);
  });
}

function subscriptionMatchesNode(uciConfig, section_id, info) {
	return !!info.hash && info.hash === uci.get(uciConfig, section_id, 'grouphash');
}

function isSubscriptionNode(uciConfig, section_id, subscriptions) {
	return subscriptions.some(info => subscriptionMatchesNode(uciConfig, section_id, info));
}

function subscriptionNodeIDs(sections) {
	return sections
		.filter(section => section['.type'] === 'node' && section.grouphash)
		.map(section => section['.name']);
}

function validateSubscriptionURLs(values) {
	const list = Array.isArray(values) ? values : (values ? [values] : []);
	const seen = new Set();
	for (const raw of list) {
		let url;
		try {
			url = new URL(raw);
		} catch (e) {
			return { code: 'invalid', value: raw };
		}
		if (!url.hostname || !['http:', 'https:'].includes(url.protocol))
			return { code: 'invalid', value: raw };

		const clean = String(raw).replace(/#.*$/, '');
		if (seen.has(clean))
			return { code: 'duplicate', value: raw, clean };
		seen.add(clean);
	}
	return null;
}

function removeNode(section_id, ev) {
	if (this.map.readonly) return;
	const button = ev?.currentTarget;
	const row = button?.closest('.tr');
	const buttons = row?.parentElement ? Array.from(row.parentElement.querySelectorAll('.cbi-button-remove')) : [];
	const buttonIndex = buttons.indexOf(button);
	const focusTarget = buttons[buttonIndex + 1] || buttons[buttonIndex - 1];
	const config = this.uciconfig || this.map.config;
	const references = nodeReferences(uci.sections(config), [section_id]);
	if (references.length) {
		ui.addNotification(null, E('p', {}, _('These nodes are still referenced. Update these settings before removing them:') + ' ' + references.join('; ')), 'error');
		return;
	}

	return deleteNodesWithConfirmation([section_id], () => {
	 row?.remove();
	 requestAnimationFrame(() => focusTarget?.focus());
	 if (this.map.data?.unload) {
	  this.map.data.unload(config);
	  return this.map.data.load(config);
	 }
	}, err => {
	 // Reload authoritative disk state so a stale tab reflects active profile changes.
	 if (this.map.data?.unload) {
	  this.map.data.unload(config);
	  return this.map.data.load(config)
	   .then(() => this.map.reset?.())
	   .then(() => ui.addNotification(null,
	    E('p', {}, err?.message || _('Removing the node failed. The node is still present in the configuration.')),
	    'error'));
	 }
	 return ui.addNotification(null,
	  E('p', {}, err?.message || _('Removing the node failed. The node is still present in the configuration.')),
	  'error');
	});
}

function indexMapFieldsDuringDependencyCheck(map) {
	const findElement = map.findElement;
	const checkDepends = map.checkDepends;
	let fields;

	map.findElement = function(name, value) {
		if (fields && name === 'data-field')
			return fields.get(value) || null;
		return findElement.apply(this, arguments);
	};
	map.checkDepends = function() {
		if (fields || !this.root)
			return checkDepends.apply(this, arguments);

		// LuCI checks each option against fields in the entire map. Index them
		// for this pass only; later edits and re-renders get a fresh index.
		fields = new Map();
		for (const field of this.root.querySelectorAll('[data-field]'))
			if (!fields.has(field.dataset.field))
				fields.set(field.dataset.field, field);
		try {
			return checkDepends.apply(this, arguments);
		} finally {
			fields = null;
		}
	};
}

function allowInsecureConfirm(ev, _section_id, value) {
	if (value === '1' && !confirm(_('Are you sure to allow insecure?')))
		ev.target.firstElementChild.checked = null;
}

function buildNodeLabels(config) {
	const byHash = Object.create(null);
	for (const source of sfo.getSubscriptionInfo(config))
		byHash[source.hash] = source;
	const candidates = Object.create(null), counts = Object.create(null);
	uci.sections(config, 'node', n => {
		const source = byHash[n.grouphash];
		const sourceTitle = source?.title && (source.configured ? source.title : _('Removed') + ' · ' + source.title);
		const value = (n.label || n['.name']) + (sourceTitle ? ' — ' + sourceTitle : '');
		candidates[n['.name']] = value;
		counts[value] = (counts[value] || 0) + 1;
	});
	for (const id in candidates)
		if (counts[candidates[id]] > 1)
			candidates[id] += ' · ' + id.slice(-6);
	return candidates;
}

function renderNodeSettings(section, data, features, main_node, routing_mode, nodeLabels) {
	let s = section, o;
	s.handleRemove = removeNode;
	s.rowcolors = true;
	s.sortable = true;
	s.nodescriptions = true;
	s.modaltitle = L.bind(sfo.loadModalTitle, this, _('Node'), _('Add a node'), data[0]);
	s.sectiontitle = L.bind(sfo.loadDefaultLabel, this, data[0]);

	{
		o = s.option(form.Button, '_apply', _('Apply'));
		o.editable = true;
		o.modalonly = false;
		o.inputstyle = 'apply';
		o.inputtitle = function(section_id) {
			if (main_node == section_id) {
				this.readonly = true;
				return _('Applied');

			} else {
				this.readonly = false;
				return _('Apply');
			}
		}
		o.onclick = function(ev, section_id) {
			if (this.map.readonly) return Promise.resolve();
			uci.set(data[0], uci.get(data[0], 'config', 'active_policy'), 'main_node', section_id);
			uci.set(data[0], 'config', 'enabled', '1');

			return this.map.save(null, true).then(() => {
				ui.changes.apply(true);
			});
		}
	}

	o = s.option(form.Value, 'label', _('Label'));
	o.load = L.bind(sfo.loadDefaultLabel, this, data[0]);
	// Display labels may repeat; internal node IDs are the identity.

	const nodeName = id => {
		const n=uci.get(data[0],id);if(!n)return _('Missing node (%s)').format(id || '—');
		return nodeLabels[id] || n.label || id;
	};
	function nodeValidation(sid) {
		const current=this.section;
		// Each validation reads the current form and UCI state. Share completed
		// work within this call only; later edits must create fresh caches.
		const validated=new Set(), visiting=new Set(), path=[];
		const get=(id,key)=>{
			if(id===sid){const option=current.children.find(o=>o.option===key);const value=option?.formvalue(sid);if(value!==null && value!==undefined)return value;}
			return uci.get(data[0],id,key);
		};
		function visit(id){
			if(visiting.has(id))throw new Error(_('Circular node dependency: %s').format([...path,id].map(nodeName).join(' → ')));
			if(validated.has(id))return;
			visiting.add(id);path.push(id);
			if(id!==sid && !uci.get(data[0],id))throw new Error(_('Missing node (%s)').format(id));
			const n={type:get(id,'type'),detour:get(id,'node_detour'),members:get(id,'group_nodes') || [],default:get(id,'group_default')};
			if(['selector','urltest'].includes(n.type)){
				if(!n.members.length)throw new Error(_('Group must contain at least one member.'));
				if(n.default && !n.members.includes(n.default))throw new Error(_('Default must be a group member.'));
			}
			for(const dep of [...n.members,...(n.detour?[n.detour]:[])])visit(dep);
			path.pop();visiting.delete(id);
			validated.add(id);
		}
		try{visit(sid);return true;}catch(e){return e.message;}
	}
	o = s.option(form.ListValue, 'type', _('Type'));
	o.value('direct', _('Direct'));
	o.value('block', _('Block'));
	o.value('anytls', _('AnyTLS'));
	o.value('http', _('HTTP'));
	if (features.with_quic) {
		o.value('hysteria', _('Hysteria'));
		o.value('hysteria2', _('Hysteria2'));
	}
	o.value('shadowsocks', _('Shadowsocks'));
	o.value('shadowtls', _('ShadowTLS'));
	o.value('socks', _('Socks'));
	o.value('ssh', _('SSH'));
	o.value('trojan', _('Trojan'));
	if (features.with_quic)
		o.value('tuic', _('Tuic'));
	if (features.with_wireguard && features.with_gvisor)
		o.value('wireguard', _('WireGuard'));
	if (features.with_tailscale) o.value('tailscale', _('Tailscale'));
	o.value('selector', _('Selector group'));
	o.value('urltest', _('Automatic selection group'));
	o.value('vless', _('VLESS'));
	o.value('vmess', _('VMess'));
	o.rmempty = false;

	o = s.option(form.Value, 'address', _('Address'));
	o.datatype = 'host';
	o.depends({type:/^(?!block$|direct$|tailscale$|selector$|urltest$).+/});
	o.rmempty = false;

	o = s.option(form.Value, 'port', _('Port'));
	o.datatype = 'port';
	o.depends({type:/^(?!block$|direct$|tailscale$|selector$|urltest$).+/});
	o.rmempty = false;

	o = s.option(form.Value, 'username', _('Username'));
	o.depends('type', 'http');
	o.depends('type', 'socks');
	o.depends('type', 'ssh');

	o = s.option(form.Value, 'password', _('Password'));
	o.password = true;
	o.depends('type', 'anytls');
	o.depends('type', 'http');
	o.depends('type', 'hysteria2');
	o.depends('type', 'shadowsocks');
	o.depends('type', 'ssh');
	o.depends('type', 'trojan');
	o.depends('type', 'tuic');
	o.depends({'type': 'shadowtls', 'shadowtls_version': '2'});
	o.depends({'type': 'shadowtls', 'shadowtls_version': '3'});
	o.depends({'type': 'socks', 'socks_version': '5'});
	o.validate = function(section_id, value) {
		if (section_id) {
			let type = this.section.formvalue(section_id, 'type');
			let required_type = [ 'anytls', 'shadowsocks', 'shadowtls', 'trojan' ];

			if (required_type.includes(type)) {
				if (type === 'shadowsocks') {
					let encmode = this.section.formvalue(section_id, 'shadowsocks_encrypt_method');
					if (encmode === 'none')
						return true;
				}
				if (!value)
					return _('Expecting: %s').format(_('non-empty value'));
			}
		}

		return true;
	}

	/* Direct config */
	o = s.option(form.ListValue, 'proxy_protocol', _('Proxy protocol'),
		_('Write proxy protocol in the connection header.'));
	o.value('', _('Disable'));
	o.value('1', _('v1'));
	o.value('2', _('v2'));
	o.depends('type', 'direct');


	// Both imported and manually created groups use the same node editor.
	const groupLabel = id => {
		if (!id) return _('No members');
		const n=uci.get(data[0],id);
		if(!n)return _('Missing node (%s)').format(id);
		return nodeName(id);
	};
	const membersOption=s.option(form.DynamicList,'group_nodes',_('Group members'),
		_('Select existing nodes or groups. Nested groups are supported; self references and dependency cycles are not allowed.'));
	membersOption.depends('type','selector');membersOption.depends('type','urltest');
	membersOption.load=function(sid){
		delete this.keylist;delete this.vallist;
		uci.sections(data[0],'node',n=>{if(n['.name']!==sid)this.value(n['.name'],groupLabel(n['.name']));});
		return this.super('load',sid);
	};
	const defaultOption=s.option(form.ListValue,'group_default',_('Default group member'),
		_('Initial selection when the core starts. Runtime switching is available in Dashboard; the first member is used when unset.'));
	defaultOption.depends('type','selector');
	function choices(sid,members,update,target=defaultOption){
		const current=update?target.formvalue(sid):uci.get(data[0],sid,'group_default');
		target.keylist=[];target.vallist=[];
		target.value('',_('First member'));
		for(const id of members)target.value(id,groupLabel(id));
		if(current && !members.includes(current))target.value(current,_('Not in this group (%s)').format(groupLabel(current)));
		if(update){
			const select=document.getElementById('widget.'+target.cbid(sid));
			if(select){select.replaceChildren(...target.keylist.map((v,i)=>E('option',{value:v},target.vallist[i])));select.value=current || '';}
		}
	}
	defaultOption.renderWidget=function(sid,index,value){choices(sid,uci.get(data[0],sid,'group_nodes') || [],false,this);return form.ListValue.prototype.renderWidget.call(this,sid,index,value);};
	defaultOption.validate=(sid,v)=>!v || (membersOption.formvalue(sid) || []).includes(v) || _('Default must be a group member.');
	membersOption.onchange=(ev,sid,values)=>choices(sid,Array.isArray(values)?values:membersOption.formvalue(sid) || [],true);
	for(const [field,label,hint,placeholder] of [
	 ['url',_('Test URL'),_('HTTP URL requested through each member to compare latency.'),'https://www.gstatic.com/generate_204'],
	 ['interval',_('Test interval (seconds)'),_('Interval between automatic latency checks. Empty uses the core default.'),'180'],
	 ['tolerance',_('Tolerance (milliseconds)'),_('Latency difference tolerated before switching to a faster member. Empty uses the core default.'),'50'],
	 ['idle_timeout',_('Idle timeout (seconds)'),_('Pause periodic checks after the group is idle. Empty uses the core default.'),'1800']
	]){
	 o=s.option(form.Value,'group_'+field,label,hint);o.depends('type','urltest');o.placeholder=placeholder;if(field!=='url')o.datatype='uinteger';
	}
	o=s.option(form.Flag,'group_interrupt_exist_connections',_('Interrupt existing connections on switch'),
		_('When enabled, switching members interrupts existing connections as well as affecting new connections.'));
	o.depends('type','selector');o.depends('type','urltest');

	/* Tailscale endpoint fields, pinned to sing-box 1.14.0. */
	for (const [field,label,hint] of [
	 ['auth_key',_('Tailscale auth key'),_('Optional for first login. Without a key, obtain the login URL from core logs or the Dashboard Tailscale tools. Existing state is reused.')],
	 ['hostname',_('Tailscale hostname'),_('Name advertised to the tailnet. Empty uses the system hostname.')],
	 ['control_url',_('Tailscale control URL'),_('Empty uses the official coordination server. Set an HTTPS URL for another compatible control server.')],
	 ['exit_node',_('Tailscale exit node'),_('Name or IP of the exit node. Without an exit node this endpoint provides tailnet access, not a general Internet proxy.')],
	 ['state_directory',_('Tailscale state directory'),_('Empty uses a private persistent directory per node under /etc/sfo/tailscale/. Keep it to preserve device identity across restarts.')],
	 ['taildrop_directory',_('Taildrop directory'),_('Empty uses a Taildrop subdirectory of this node’s state directory. Received files consume router storage; choose external storage for large files.')],
	 ['system_interface_name',_('Tailscale interface name'),_('Optional name for the system TUN interface. Avoid names already used by SFO or other services.')]
	]) {
	 o=s.option(form.Value,'tailscale_'+field,label,hint);o.depends('type','tailscale');
	 if(field==='auth_key')o.password=true;
	 if(field==='control_url')o.validate=(sid,value)=>!value || /^https:\/\/[^\s]+$/.test(value) || _('Use an HTTPS URL.');
	 if(field.endsWith('directory'))o.validate=(sid,value)=>!value || (value.startsWith('/') && !/[\r\n]/.test(value)) || _('Use an absolute directory path.');
	}
	for (const [field,label,hint] of [
	 ['ephemeral',_('Ephemeral Tailscale device'),_('Register a temporary device rather than a permanent tailnet member.')],
	 ['accept_routes',_('Accept tailnet routes'),_('Accept subnet routes advertised by other tailnet devices.')],
	 ['exit_node_allow_lan_access',_('Allow LAN access with exit node'),_('Allow locally accessible subnets to bypass the exit node. Availability also depends on advertised routes.')],
	 ['advertise_exit_node',_('Advertise as exit node'),_('Offer this device as an exit node. Approval and access policy are managed in the Tailscale administration console.')],
	 ['system_interface',_('Create Tailscale system interface'),_('Create an additional system TUN interface. This is separate from SFO traffic interception and requires kmod-tun.')],
	 ['ssh_server',_('Enable Tailscale SSH'),_('Serve SSH on tailnet port 22 using local system accounts and Tailscale SSH access policies.')],
	 ['ssh_disable_pty',_('Disable SSH PTY'),_('Refuse terminal allocation for Tailscale SSH.')],
	 ['ssh_disable_sftp',_('Disable SSH SFTP'),_('Refuse SFTP over Tailscale SSH.')],
	 ['ssh_disable_forwarding',_('Disable SSH forwarding'),_('Refuse TCP, Unix-socket and agent forwarding over Tailscale SSH.')]
	]) {o=s.option(form.Flag,'tailscale_'+field,label,hint);o.default='0';o.depends(field.startsWith('ssh_disable')?{type:'tailscale',tailscale_ssh_server:'1'}:{type:'tailscale'});}
	for(const [field,label,datatype] of [
	 ['advertise_routes',_('Advertised tailnet subnets'),'cidr'],['advertise_tags',_('Advertised Tailscale tags'),'string'],['relay_server_static_endpoints',_('Relay static endpoints'),'ipaddrport(1)']
	]) {o=s.option(form.DynamicList,'tailscale_'+field,label);o.depends('type','tailscale');o.datatype=datatype;}
	for(const [field,label,hint,datatype] of [
	 ['listen_port',_('Tailscale UDP port'),_('Empty or 0 selects an automatic peer-to-peer UDP port.'),'range(0,65535)'],
	 ['relay_server_port',_('Tailscale relay port'),_('Optional UDP port for peer relay connections. Leave empty to retain the default.'),'range(0,65535)'],
	 ['system_interface_mtu',_('Tailscale interface MTU'),_('Empty uses the Tailscale default MTU.'),'uinteger'],
	 ['udp_timeout',_('Tailscale UDP idle timeout'),_('Seconds. Empty uses 300 seconds.'),'uinteger']
	]) {o=s.option(form.Value,'tailscale_'+field,label,hint);o.depends('type','tailscale');o.datatype=datatype;}

	/* Hysteria2 1.14 options */
	o = s.option(form.Flag, 'hysteria_disable_chrome_parrot', _('Disable Chrome QUIC handshake'),
		_('Enable for Hysteria2 servers with Ed25519 certificates or to retain the older handshake behavior.'));
	o.depends('type', 'hysteria2');
	o = s.option(form.ListValue, 'hysteria_bbr_profile', _('Hysteria2 BBR profile'));
	for (let profile of ['standard', 'conservative', 'aggressive']) o.value(profile);
	o.depends('type', 'hysteria2');
	o = s.option(form.Value, 'hysteria_hop_interval_max', _('Maximum hop interval (seconds)'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria2');
	/* AnyTLS config start */
	o = s.option(form.Value, 'anytls_idle_session_check_interval', _('Idle session check interval'),
		_('Interval checking for idle sessions, in seconds.'));
	o.datatype = 'uinteger';
	o.placeholder = '30';
	o.depends('type', 'anytls');

	o = s.option(form.Value, 'anytls_idle_session_timeout', _('Idle session check timeout'),
		_('In the check, close sessions that have been idle for longer than this, in seconds.'));
	o.datatype = 'uinteger';
	o.placeholder = '30';
	o.depends('type', 'anytls');

	o = s.option(form.Value, 'anytls_min_idle_session', _('Minimum idle sessions'),
		_('In the check, at least the first <code>n</code> idle sessions are kept open.'));
	o.datatype = 'uinteger';
	o.placeholder = '0';
	o.depends('type', 'anytls');
	/* AnyTLS config end */

	/* Hysteria (2) config start */
	o = s.option(form.DynamicList, 'hysteria_hopping_port', _('Hopping port'));
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.validate = sfo.validatePortRange;

	o = s.option(form.Value, 'hysteria_hop_interval', _('Hop interval'),
		_('Port hopping interval in seconds.'));
	o.datatype = 'uinteger';
	o.placeholder = '30';
	o.depends({'type': 'hysteria', 'hysteria_hopping_port': /[\s\S]/});
	o.depends({'type': 'hysteria2', 'hysteria_hopping_port': /[\s\S]/});

	o = s.option(form.ListValue, 'hysteria_protocol', _('Protocol'));
	o.value('udp');
	/* WeChat-Video / FakeTCP are unsupported by sing-box currently
	 * o.value('wechat-video');
	 * o.value('faketcp');
	 */
	o.default = 'udp';
	o.depends('type', 'hysteria');
	o.rmempty = false;

	o = s.option(form.ListValue, 'hysteria_auth_type', _('Authentication type'));
	o.value('', _('Disable'));
	o.value('base64', _('Base64'));
	o.value('string', _('String'));
	o.depends('type', 'hysteria');

	o = s.option(form.Value, 'hysteria_auth_payload', _('Authentication payload'));
	o.password = true
	o.depends({'type': 'hysteria', 'hysteria_auth_type': /[\s\S]/});
	o.rmempty = false;

	o = s.option(form.ListValue, 'hysteria_obfs_type', _('Obfuscate type'));
	o.value('', _('Disable'));
	o.value('salamander', _('Salamander'));
	o.value('gecko', _('Gecko'));
	o.depends('type', 'hysteria2');

	for (let [field, label] of [['hysteria_obfs_min_packet_size', _('Minimum obfuscation packet size')], ['hysteria_obfs_max_packet_size', _('Maximum obfuscation packet size')]]) {
		o = s.option(form.Value, field, label);
		o.datatype = 'uinteger';
		o.depends({type: 'hysteria2', hysteria_obfs_type: 'gecko'});
	}

	o = s.option(form.Value, 'hysteria_obfs_password', _('Obfuscate password'));
	o.password = true;
	o.depends('type', 'hysteria');
	o.depends({'type': 'hysteria2', 'hysteria_obfs_type': /[\s\S]/});

	o = s.option(form.Value, 'hysteria_down_mbps', _('Max download speed'),
		_('Max download speed in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');

	o = s.option(form.Value, 'hysteria_up_mbps', _('Max upload speed'),
		_('Max upload speed in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');

	o = s.option(form.Value, 'hysteria_recv_window_conn', _('QUIC stream receive window'),
		_('The QUIC stream-level flow control window for receiving data.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');

	o = s.option(form.Value, 'hysteria_revc_window', _('QUIC connection receive window'),
		_('The QUIC connection-level flow control window for receiving data.'));
	o.datatype = 'uinteger';
	o.depends('type', 'hysteria');

	o = s.option(form.Flag, 'hysteria_disable_mtu_discovery', _('Disable Path MTU discovery'),
		_('Disables Path MTU Discovery (RFC 8899). Packets will then be at most 1252 (IPv4) / 1232 (IPv6) bytes in size.'));
	o.depends('type', 'hysteria');
	/* Hysteria (2) config end */

	/* Shadowsocks config start */
	o = s.option(form.ListValue, 'shadowsocks_network', _('Network'));
	o.value('', _('Default'));
	o.value('tcp', _('TCP'));
	o.value('udp', _('UDP'));
	o.depends('type', 'shadowsocks');

	o = s.option(form.ListValue, 'shadowsocks_encrypt_method', _('Encrypt method'));
	for (let i of sfo.shadowsocks_encrypt_methods)
		o.value(i);
	/* Stream ciphers */
	o.value('aes-128-ctr');
	o.value('aes-192-ctr');
	o.value('aes-256-ctr');
	o.value('aes-128-cfb');
	o.value('aes-192-cfb');
	o.value('aes-256-cfb');
	o.value('chacha20');
	o.value('chacha20-ietf');
	o.value('rc4-md5');
	o.default = 'aes-128-gcm';
	o.depends('type', 'shadowsocks');
	o.rmempty = false;

	o = s.option(form.ListValue, 'shadowsocks_plugin', _('Plugin'));
	o.value('', _('none'));
	o.value('obfs-local');
	o.value('v2ray-plugin');
	o.depends('type', 'shadowsocks');

	o = s.option(form.Value, 'shadowsocks_plugin_opts', _('Plugin opts'));
	o.depends('shadowsocks_plugin', 'obfs-local');
	o.depends('shadowsocks_plugin', 'v2ray-plugin');
	/* Shadowsocks config end */

	/* ShadowTLS config */
	o = s.option(form.ListValue, 'shadowtls_version', _('ShadowTLS version'));
	o.value('1', _('v1'));
	o.value('2', _('v2'));
	o.value('3', _('v3'));
	o.default = '1';
	o.depends('type', 'shadowtls');
	o.rmempty = false;

	/* Socks config */
	o = s.option(form.ListValue, 'socks_version', _('Socks version'));
	o.value('4', _('Socks4'));
	o.value('4a', _('Socks4A'));
	o.value('5', _('Socks5'));
	o.default = '5';
	o.depends('type', 'socks');
	o.rmempty = false;

	/* SSH config start */
	o = s.option(form.Value, 'ssh_client_version', _('Client version'),
		_('Random version will be used if empty.'));
	o.depends('type', 'ssh');

	o = s.option(form.DynamicList, 'ssh_host_key', _('Host key'),
		_('Accept any if empty.'));
	o.depends('type', 'ssh');

	o = s.option(form.DynamicList, 'ssh_host_key_algo', _('Host key algorithms'))
	o.depends('type', 'ssh');

	o = s.option(form.DynamicList, 'ssh_priv_key', _('Private key'));
	o.password = true;
	o.depends('type', 'ssh');

	o = s.option(form.Value, 'ssh_priv_key_pp', _('Private key passphrase'));
	o.password = true;
	o.depends('type', 'ssh');
	/* SSH config end */

	/* TUIC config start */
	o = s.option(form.Value, 'uuid', _('UUID'));
	o.password = true;
	o.depends('type', 'tuic');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.validate = sfo.validateUUID;

	o = s.option(form.ListValue, 'tuic_congestion_control', _('Congestion control algorithm'),
		_('QUIC congestion control algorithm.'));
	o.value('cubic', _('CUBIC'));
	o.value('new_reno', _('New Reno'));
	o.value('bbr', _('BBR'));
	o.default = 'cubic';
	o.depends('type', 'tuic');
	o.rmempty = false;

	o = s.option(form.ListValue, 'tuic_udp_relay_mode', _('UDP relay mode'),
		_('UDP packet relay mode.'));
	o.value('', _('Default'));
	o.value('native', _('Native'));
	o.value('quic', _('QUIC'));
	o.depends('type', 'tuic');

	o = s.option(form.Flag, 'tuic_udp_over_stream', _('UDP over stream'),
		_('This is the TUIC port of the UDP over TCP protocol, designed to provide a QUIC stream based UDP relay mode that TUIC does not provide.'));
	o.depends({'type': 'tuic','tuic_udp_relay_mode': ''});

	o = s.option(form.Flag, 'tuic_enable_zero_rtt', _('Enable 0-RTT handshake'),
		_('Enable 0-RTT QUIC connection handshake on the client side. This is not impacting much on the performance, as the protocol is fully multiplexed.<br/>' +
			'Disabling this is highly recommended, as it is vulnerable to replay attacks.'));
	o.depends('type', 'tuic');

	o = s.option(form.Value, 'tuic_heartbeat', _('Heartbeat interval'),
		_('Interval for sending heartbeat packets for keeping the connection alive (in seconds).'));
	o.datatype = 'uinteger';
	o.default = '10';
	o.depends('type', 'tuic');
	/* Tuic config end */

	/* VMess / VLESS config start */
	o = s.option(form.ListValue, 'vless_flow', _('Flow'));
	o.value('', _('None'));
	o.value('xtls-rprx-vision');
	o.depends('type', 'vless');

	o = s.option(form.Value, 'vmess_alterid', _('Alter ID'),
		_('Legacy protocol support (VMess MD5 Authentication) is provided for compatibility purposes only, use of alterId > 1 is not recommended.'));
	o.datatype = 'uinteger';
	o.depends('type', 'vmess');

	o = s.option(form.ListValue, 'vmess_encrypt', _('Encrypt method'));
	o.value('auto');
	o.value('none');
	o.value('zero');
	o.value('aes-128-gcm');
	o.value('chacha20-poly1305');
	o.default = 'auto';
	o.depends('type', 'vmess');
	o.rmempty = false;

	o = s.option(form.Flag, 'vmess_global_padding', _('Global padding'),
		_('Protocol parameter. Will waste traffic randomly if enabled (enabled by default in v2ray and cannot be disabled).'));
	o.default = o.enabled;
	o.depends('type', 'vmess');
	o.rmempty = false;

	o = s.option(form.Flag, 'vmess_authenticated_length', _('Authenticated length'),
		_('Protocol parameter. Enable length block encryption.'));
	o.depends('type', 'vmess');
	/* VMess config end */

	/* Transport config start */
	o = s.option(form.ListValue, 'transport', _('Transport'),
		_('No TCP transport, plain HTTP is merged into the HTTP transport.'));
	o.value('', _('None'));
	o.value('grpc', _('gRPC'));
	o.value('http', _('HTTP'));
	o.value('httpupgrade', _('HTTPUpgrade'));
	o.value('quic', _('QUIC'));
	o.value('ws', _('WebSocket'));
	o.depends('type', 'trojan');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.onchange = function(ev, section_id, value) {
		let desc = this.map.findElement('id', 'cbid.sfo.%s.transport'.format(section_id)).nextElementSibling;
		if (value === 'http')
			desc.innerHTML = _('TLS is not enforced. If TLS is not configured, plain HTTP 1.1 is used.');
		else if (value === 'quic')
			desc.innerHTML = _('No additional encryption support: It\'s basically duplicate encryption.');
		else
			desc.innerHTML = _('No TCP transport, plain HTTP is merged into the HTTP transport.');

		let tls = this.map.findElement('id', 'cbid.sfo.%s.tls'.format(section_id)).firstElementChild;
		if ((value === 'http' && tls.checked) || (value === 'grpc' && !features.with_grpc)) {
			this.map.findElement('id', 'cbid.sfo.%s.http_idle_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('Specifies the period of time (in seconds) after which a health check will be performed using a ping frame if no frames have been received on the connection.<br/>' +
					'Please note that a ping response is considered a received frame, so if there is no other traffic on the connection, the health check will be executed every interval.');

			this.map.findElement('id', 'cbid.sfo.%s.http_ping_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('Specifies the timeout duration (in seconds) after sending a PING frame, within which a response must be received.<br/>' +
					'If a response to the PING frame is not received within the specified timeout duration, the connection will be closed.');
		} else if (value === 'grpc' && features.with_grpc) {
			this.map.findElement('id', 'cbid.sfo.%s.http_idle_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('If the transport doesn\'t see any activity after a duration of this time (in seconds), it pings the client to check if the connection is still active.');

			this.map.findElement('id', 'cbid.sfo.%s.http_ping_timeout'.format(section_id)).nextElementSibling.innerHTML =
				_('The timeout (in seconds) that after performing a keepalive check, the client will wait for activity. If no activity is detected, the connection will be closed.');
		}
	}

	/* gRPC config start */
	o = s.option(form.Value, 'grpc_servicename', _('gRPC service name'));
	o.depends('transport', 'grpc');

	if (features.with_grpc) {
		o = s.option(form.Flag, 'grpc_permit_without_stream', _('gRPC permit without stream'),
			_('If enabled, the client transport sends keepalive pings even with no active connections.'));
		o.depends('transport', 'grpc');
	}
	/* gRPC config end */

	/* HTTP(Upgrade) config start */
	o = s.option(form.DynamicList, 'http_host', _('Host'));
	o.validate = sfo.validateHTTPHost;
	o.depends('transport', 'http');

	o = s.option(form.Value, 'httpupgrade_host', _('Host'));
	o.validate = sfo.validateHTTPHost;
	o.depends('transport', 'httpupgrade');

	o = s.option(form.Value, 'http_path', _('Path'));
	o.depends('transport', 'http');
	o.depends('transport', 'httpupgrade');

	o = s.option(form.Value, 'http_method', _('Method'));
	o.value('GET', _('GET'));
	o.value('PUT', _('PUT'));
	o.depends('transport', 'http');

	o = s.option(form.Value, 'http_idle_timeout', _('Idle timeout'),
		_('Specifies the period of time (in seconds) after which a health check will be performed using a ping frame if no frames have been received on the connection.<br/>' +
			'Please note that a ping response is considered a received frame, so if there is no other traffic on the connection, the health check will be executed every interval.'));
	o.datatype = 'uinteger';
	o.depends('transport', 'grpc');
	o.depends({'transport': 'http', 'tls': '1'});

	o = s.option(form.Value, 'http_ping_timeout', _('Ping timeout'),
		_('Specifies the timeout duration (in seconds) after sending a PING frame, within which a response must be received.<br/>' +
			'If a response to the PING frame is not received within the specified timeout duration, the connection will be closed.'));
	o.datatype = 'uinteger';
	o.depends('transport', 'grpc');
	o.depends({'transport': 'http', 'tls': '1'});
	/* HTTP config end */

	/* WebSocket config start */
	o = s.option(form.DynamicList, 'ws_host', _('Host header'));
	o.validate = sfo.validateHTTPHost;
	o.depends('transport', 'ws');
	o.depends('transport', 'http');
	o.depends('transport', 'httpupgrade');

	o = s.option(form.Value, 'ws_path', _('Path'));
	o.depends('transport', 'ws');

	o = s.option(form.Value, 'websocket_early_data', _('Early data'),
		_('Allowed payload size is in the request.'));
	o.datatype = 'uinteger';
	o.value('2048');
	o.depends('transport', 'ws');

	o = s.option(form.Value, 'websocket_early_data_header', _('Early data header name'));
	o.value('Sec-WebSocket-Protocol');
	o.depends('transport', 'ws');
	/* WebSocket config end */

	o = s.option(form.ListValue, 'packet_encoding', _('Packet encoding'));
	o.value('', _('none'));
	o.value('packetaddr', _('packet addr (v2ray-core v5+)'));
	o.value('xudp', _('Xudp (Xray-core)'));
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	/* Transport config end */

	/* Wireguard config start */
	o = s.option(form.DynamicList, 'wireguard_local_address', _('Local address'),
		_('List of IP (v4 or v6) addresses prefixes to be assigned to the interface.'));
	o.datatype = 'cidr';
	o.depends('type', 'wireguard');
	o.rmempty = false;

	o = s.option(form.Value, 'wireguard_private_key', _('Private key'),
		_('WireGuard requires base64-encoded private keys.'));
	o.password = true;
	o.depends('type', 'wireguard');
	o.validate = L.bind(sfo.validateBase64Key, this, 44);
	o.rmempty = false;

	o = s.option(form.Value, 'wireguard_peer_public_key', _('Peer pubkic key'),
		_('WireGuard peer public key.'));
	o.depends('type', 'wireguard');
	o.validate = L.bind(sfo.validateBase64Key, this, 44);
	o.rmempty = false;

	o = s.option(form.Value, 'wireguard_pre_shared_key', _('Pre-shared key'),
		_('WireGuard pre-shared key.'));
	o.password = true;
	o.depends('type', 'wireguard');
	o.validate = L.bind(sfo.validateBase64Key, this, 44);

	o = s.option(form.DynamicList, 'wireguard_reserved', _('Reserved field bytes'));
	o.datatype = 'integer';
	o.depends('type', 'wireguard');

	o = s.option(form.Value, 'wireguard_mtu', _('MTU'));
	o.datatype = 'range(0,9000)';
	o.placeholder = '1408';
	o.depends('type', 'wireguard');

	o = s.option(form.Value, 'wireguard_persistent_keepalive_interval', _('Persistent keepalive interval'),
		_('In seconds. Disabled by default.'));
	o.datatype = 'uinteger';
	o.depends('type', 'wireguard');
	/* Wireguard config end */

	/* Mux config start */
	o = s.option(form.Flag, 'multiplex', _('Multiplex'));
	o.depends('type', 'shadowsocks');
	o.depends('type', 'trojan');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');

	o = s.option(form.ListValue, 'multiplex_protocol', _('Protocol'),
		_('Multiplex protocol.'));
	o.value('h2mux');
	o.value('smux');
	o.value('yamux');
	o.default = 'h2mux';
	o.depends('multiplex', '1');
	o.rmempty = false;

	o = s.option(form.Value, 'multiplex_max_connections', _('Maximum connections'));
	o.datatype = 'uinteger';
	o.depends('multiplex', '1');

	o = s.option(form.Value, 'multiplex_min_streams', _('Minimum streams'),
		_('Minimum multiplexed streams in a connection before opening a new connection.'));
	o.datatype = 'uinteger';
	o.depends('multiplex', '1');

	o = s.option(form.Value, 'multiplex_max_streams', _('Maximum streams'),
		_('Maximum multiplexed streams in a connection before opening a new connection.<br/>' +
			'Conflict with <code>%s</code> and <code>%s</code>.').format(
				_('Maximum connections'), _('Minimum streams')));
	o.datatype = 'uinteger';
	o.depends({'multiplex': '1', 'multiplex_max_connections': '', 'multiplex_min_streams': ''});

	o = s.option(form.Flag, 'multiplex_padding', _('Enable padding'));
	o.depends('multiplex', '1');

	o = s.option(form.Flag, 'multiplex_brutal', _('Enable TCP Brutal'),
		_('Enable TCP Brutal congestion control algorithm'));
	o.depends('multiplex', '1');

	o = s.option(form.Value, 'multiplex_brutal_down', _('Download bandwidth'),
		_('Download bandwidth in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('multiplex_brutal', '1');

	o = s.option(form.Value, 'multiplex_brutal_up', _('Upload bandwidth'),
		_('Upload bandwidth in Mbps.'));
	o.datatype = 'uinteger';
	o.depends('multiplex_brutal', '1');
	/* Mux config end */

	/* TLS config start */
	o = s.option(form.Flag, 'tls', _('TLS'));
	o.depends('type', 'anytls');
	o.depends('type', 'http');
	o.depends('type', 'hysteria');
	o.depends('type', 'hysteria2');
	o.depends('type', 'shadowtls');
	o.depends('type', 'trojan');
	o.depends('type', 'tuic');
	o.depends('type', 'vless');
	o.depends('type', 'vmess');
	o.validate = function(section_id, _value) {
		if (section_id) {
			let type = this.map.lookupOption('type', section_id)[0].formvalue(section_id);
			let tls = this.map.findElement('id', 'cbid.sfo.%s.tls'.format(section_id)).firstElementChild;

			if (['anytls', 'hysteria', 'hysteria2', 'shadowtls', 'tuic'].includes(type)) {
				tls.checked = true;
				tls.disabled = true;
			} else {
				tls.disabled = null;
			}
		}

		return true;
	}

	o = s.option(form.Value, 'tls_sni', _('TLS SNI'),
		_('Used to verify the hostname on the returned certificates unless insecure is given.'));
	o.depends('tls', '1');

	o = s.option(form.DynamicList, 'tls_alpn', _('TLS ALPN'),
		_('List of supported application level protocols, in order of preference.'));
	o.depends('tls', '1');

	o = s.option(form.Flag, 'tls_insecure', _('Allow insecure'),
		_('Allow insecure connection at TLS client.') +
		'<br/>' +
		_('This is <strong>DANGEROUS</strong>, your traffic is almost like <strong>PLAIN TEXT</strong>! Use at your own risk!'));
	o.depends('tls', '1');
	o.onchange = allowInsecureConfirm;

	o = s.option(form.Value, 'tls_handshake_timeout', _('TLS handshake timeout (seconds)'));
	o.datatype = 'uinteger';
	o.depends('tls', '1');
	o = s.option(form.DynamicList, 'tls_certificate_public_key_sha256', _('Pinned certificate public key SHA256'));
	o.depends('tls', '1');
	o = s.option(form.ListValue, 'tls_min_version', _('Minimum TLS version'),
		_('The minimum TLS version that is acceptable.'));
	o.value('', _('default'));
	for (let i of sfo.tls_versions)
		o.value(i);
	o.depends('tls', '1');

	o = s.option(form.ListValue, 'tls_max_version', _('Maximum TLS version'),
		_('The maximum TLS version that is acceptable.'));
	o.value('', _('default'));
	for (let i of sfo.tls_versions)
		o.value(i);
	o.depends('tls', '1');

	o = s.option(sfo.CBIStaticList, 'tls_cipher_suites', _('Cipher suites'),
		_('The elliptic curves that will be used in an ECDHE handshake, in preference order. If empty, the default will be used.'));
	for (let i of sfo.tls_cipher_suites)
		o.value(i);
	o.depends('tls', '1');
	o.optional = true;

	o = s.option(form.Flag, 'tls_self_sign', _('Append self-signed certificate'),
		_('If you have the root certificate, use this option instead of allowing insecure.'));
	o.depends('tls_insecure', '0');

	o = s.option(form.Value, 'tls_cert_path', _('Certificate path'),
		_('The path to the server certificate, in PEM format.'));
	o.value('/etc/sfo/certs/client_ca.pem');
	o.depends('tls_self_sign', '1');
	o.validate = sfo.validateCertificatePath;
	o.rmempty = false;

	o = s.option(form.Button, '_upload_cert', _('Upload certificate'),
		_('<strong>Save your configuration before uploading files!</strong>'));
	o.inputstyle = 'action';
	o.inputtitle = _('Upload...');
	o.depends({'tls_self_sign': '1', 'tls_cert_path': '/etc/sfo/certs/client_ca.pem'});
	o.onclick = L.bind(sfo.uploadCertificate, this, _('certificate'), 'client_ca');

	o = s.option(form.Flag, 'tls_ech', _('Enable ECH'),
		_('ECH (Encrypted Client Hello) is a TLS extension that allows a client to encrypt the first part of its ClientHello message.'));
	o.depends('tls', '1');

	o = s.option(form.Value, 'tls_ech_config_path', _('ECH config path'),
		_('The path to the ECH config, in PEM format. If empty, load from DNS will be attempted.'));
	o.value('/etc/sfo/certs/client_ech_conf.pem');
	o.depends('tls_ech', '1');

	o = s.option(form.Button, '_upload_ech_config', _('Upload ECH config'),
		_('<strong>Save your configuration before uploading files!</strong>'));
	o.inputstyle = 'action';
	o.inputtitle = _('Upload...');
	o.depends({'tls_ech': '1', 'tls_ech_config_path': '/etc/sfo/certs/client_ech_conf.pem'});
	o.onclick = L.bind(sfo.uploadCertificate, this, _('ECH config'), 'client_ech_conf');

	if (features.with_utls) {
		o = s.option(form.ListValue, 'tls_utls', _('uTLS fingerprint'),
			_('uTLS is a fork of "crypto/tls", which provides ClientHello fingerprinting resistance.'));
		o.value('', _('Disable'));
		o.value('360');
		o.value('android');
		o.value('chrome');
		o.value('edge');
		o.value('firefox');
		o.value('ios');
		o.value('qq');
		o.value('random');
		o.value('randomized');
		o.value('safari');
		o.depends({'tls': '1', 'type': /^((?!hysteria2?|tuic$).)+$/});
		o.validate = function(section_id, value) {
			if (section_id) {
				let tls_reality = this.map.findElement('id', 'cbid.sfo.%s.tls_reality'.format(section_id)).firstElementChild;
				if (tls_reality.checked && !value)
					return _('Expecting: %s').format(_('non-empty value'));

				let vless_flow = this.map.lookupOption('vless_flow', section_id)[0].formvalue(section_id);
				if ((tls_reality.checked || vless_flow) && ['360', 'android'].includes(value))
					return _('Unsupported fingerprint!');
			}

			return true;
		}

		o = s.option(form.Flag, 'tls_reality', _('REALITY'));
		o.depends({'tls': '1', 'type': 'anytls'});
		o.depends({'tls': '1', 'type': 'vless'});

		o = s.option(form.Value, 'tls_reality_public_key', _('REALITY public key'));
		o.password = true;
		o.depends('tls_reality', '1');
		o.rmempty = false;

		o = s.option(form.Value, 'tls_reality_short_id', _('REALITY short ID'));
		o.password = true;
		o.depends('tls_reality', '1');
	}
	/* TLS config end */

	/* Extra settings start */
	o = s.option(form.Flag, 'tcp_fast_open', _('TCP fast open'));
	o.depends({ type: /^(?!selector$|urltest$).+/ });

	o = s.option(form.Flag, 'tcp_multi_path', _('MultiPath TCP'));
	o.depends({ type: /^(?!selector$|urltest$).+/ });

	o = s.option(form.Flag, 'udp_fragment', _('UDP Fragment'),
		_('Enable UDP fragmentation.'));
	o.rmempty = false;
	o.depends({ type: /^(?!selector$|urltest$).+/ });
	o.cfgvalue = function(sid) {
		return uci.get(data[0], sid, this.option) ??
			(['direct', 'hysteria', 'hysteria2', 'tuic'].includes(uci.get(data[0], sid, 'type')) ? '1' : '0');
	};

	o = s.option(form.Flag, 'udp_over_tcp', _('UDP over TCP'),
		_('Enable the SUoT protocol, requires server support. Conflict with multiplex.'));
	o.depends('type', 'socks');
	o.depends({'type': 'shadowsocks', 'multiplex': '0'});

	o = s.option(form.ListValue, 'udp_over_tcp_version', _('SUoT version'));
	o.value('1', _('v1'));
	o.value('2', _('v2'));
	o.default = '2';
	o.depends('udp_over_tcp', '1');
	/* Extra settings end */

	o = s.option(form.Flag, '_dial_advanced', _('Advanced connection settings'));
	o.default = '0';
	o.depends({ type: /^(?!selector$|urltest$|tailscale$|wireguard$).+/ });
	o.cfgvalue = sid => ['node_detour', 'node_bind_interface', 'node_domain_resolver', 'node_domain_strategy'].some(k => uci.get(data[0], sid, k)) ? '1' : '0';
	o.write = () => {};
	o.remove = () => {};

	o = s.option(sfo.CBILazyListValue, 'node_detour', _('Upstream outbound'),
		_('Connect to this proxy through the selected outbound.'));
	o.value('', _('Connect directly'));
	o.load = function(sid) {
		this.keylist = []; this.vallist = []; this.lazyChoices = {};
		this.value('', _('Connect directly'));
		uci.sections(data[0], 'node', n => {
			if (n['.name'] !== sid) {
				const label = nodeName(n['.name']);
				this.value(n['.name'], label);
				this.lazyChoices[n['.name']] = label;
			}
		});
		return this.super('load', sid);
	};
	o.depends({ type: /^(?!selector$|urltest$|tailscale$|wireguard$).+/, _dial_advanced: '1' });
	o.validate = nodeValidation;
	o.retain = true;

	o = s.option(widgets.DeviceSelect, 'node_bind_interface', _('Bind interface'),
		_('Used for a direct connection to the proxy server. Dial fields such as interface binding are ignored when an upstream is set.'));
	o.multiple = false;
	o.noaliases = true;
	o.retain = true;
	o.depends({ type: /^(?!selector$|urltest$|tailscale$|wireguard$).+/, _dial_advanced: '1' });

	o = s.option(form.ListValue, 'node_domain_resolver', _('Server address resolver'),
		_('DNS server tags come from the native policy. An unavailable resolver prevents applying the configuration.'));
	o.value('', _('Use routing default'));
	if (routing_mode === 'custom') {
		try {
			const policy = JSON.parse(uci.get(data[0], uci.get(data[0], 'config', 'active_policy') || 'policy', 'native') || '{}');
			for (const server of policy.dns?.servers || [])
				if (server.tag) o.value(server.tag);
		} catch (_) {}
	} else {
		o.value('default-dns', _('Direct DNS'));
		o.value('proxy-dns', _('Proxy DNS'));
	}
	o.load = function(sid) {
		const resolver = uci.get(data[0], sid, 'node_domain_resolver');
		if (resolver && !this.keylist.includes(resolver)) this.value(resolver, resolver);
		return this.super('load', sid);
	};

	o.retain = true;
	o.depends({ type: /^(?!selector$|urltest$|tailscale$|wireguard$).+/, _dial_advanced: '1' });

	o = s.option(form.ListValue, 'node_domain_strategy', _('Server address strategy'));
	o.value('', _('Use routing default'));
	for (const key in sfo.dns_strategy)
		if (key) o.value(key, sfo.dns_strategy[key]);
	o.retain = true;
	o.depends({ type: /^(?!selector$|urltest$|tailscale$|wireguard$).+/, _dial_advanced: '1' });

	for (const field of s.children) {
		if (!['type', '_apply'].includes(field.option))
			field.modalonly = true;
	}
	const groupMembers = s.children.find(o => o.option === 'group_nodes');
	groupMembers.validate = nodeValidation;
	o = s.option(form.DummyValue, '_node_summary', _('Node / group details'));
	o.modalonly = false;
	o.cfgvalue = function(sid) {
		const n = uci.get(data[0], sid) || {};
		const via = n.node_detour ? ' · ' + _('Via %s').format(nodeName(n.node_detour)) : '';
		if (['selector', 'urltest'].includes(n.type)) {
			const members = n.group_nodes || [];
			const selected = n.type === 'selector' ? _('Default: %s').format(groupLabel(n.group_default || members[0])) : _('Automatic latency selection');
			return _('%s members').format(members.length) + ' · ' + selected + ' — ' + members.map(id => uci.get(data[0], id, 'label') || id).join(', ');
		}
		if (n.type === 'tailscale') return (n.tailscale_exit_node ? _('Exit node: %s').format(n.tailscale_exit_node) : _('Tailnet access')) + via;
		if (n.type === 'direct') return _('Direct connection') + via;
		if (n.type === 'block') return _('Block');
		return (n.address || '—') + (n.port ? ':' + n.port : '') + (n.tls === '1' ? ' · TLS' : '') + (n.transport ? ' · ' + n.transport : '') + via;
	};
	return s;
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('sfo'),
			sfo.getBuiltinFeatures()
		]);
	},

	render(data) {
		let m, s, o, ss, so;
		let active_policy = uci.get(data[0], 'config', 'active_policy');
		let main_node = uci.get(data[0], active_policy, 'main_node');
		let routing_mode = uci.get(data[0], active_policy, 'template');
		let features = data[1];
		let nodeLabels = buildNodeLabels(data[0]);

		/* Cache subscription information, it will be called multiple times */
		const subinfo = sfo.getSubscriptionInfo(data[0]);

		m = new form.Map('sfo', _('Edit nodes'));
		indexMapFieldsDuringDependencyCheck(m);

		s = m.section(form.NamedSection, 'subscription', 'sfo');

		/* Node settings start */
		/* User nodes start */
		s.tab('node', _('Nodes'));
		o = s.taboption('node', form.SectionValue, '_node', form.GridSection, 'node');
		ss = renderNodeSettings(o.subsection, data, features, main_node, routing_mode, nodeLabels);
		ss.addremove = true;
		ss.filter = function(section_id) {
			return !isSubscriptionNode(data[0], section_id, subinfo);
		}
		/* Import subscription links start */
		/* Thanks to luci-app-shadowsocks-libev */
		ss.handleLinkImport = function() {
			let textarea = new ui.Textarea();
			ui.showModal(_('Import share links'), [
				E('p', _('Paste one proxy share link per line. Duplicate lines are ignored. For sing-box JSON or SIP008, use a subscription URL.')),
				textarea.render(),
				E('div', { class: 'right' }, [
					E('button', {
						class: 'btn cbi-button',
						click: ui.hideModal
					}, [ _('Cancel') ]),
					'',
					E('button', {
						class: 'btn cbi-button cbi-button-action',
						click: ui.createHandlerFn(this, async () => {
							const input = textarea.getValue().trim();
							if (input) {
								let result;
								try { result = await sfo.parseShareLinks(input); }
								catch (err) { ui.addNotification(null, E('p', err.message)); return; }
								let allow_insecure = uci.get(data[0], 'subscription', 'allow_insecure');
								let packet_encoding = uci.get(data[0], 'subscription', 'packet_encoding');
								let imported_node = 0;
								result.nodes.forEach((config) => {
									if (config) {
										if (config.tls === '1' && allow_insecure === '1')
											config.tls_insecure = '1'
										if (['vless', 'vmess'].includes(config.type))
											config.packet_encoding = packet_encoding

										let sid = uci.add(data[0], 'node');
										Object.keys(config).forEach((k) => {
											uci.set(data[0], sid, k, config[k]);
										});
										imported_node++;
									}
								});

								if (imported_node === 0)
									ui.addNotification(null, E('p', _('No valid share link found.')));
								else
									ui.addNotification(null, E('p', _('Successfully imported %s nodes of total %s.').format(
										imported_node, result.total)));

								return uci.save()
									.then(L.bind(this.map.load, this.map))
									.then(L.bind(this.map.reset, this.map))
									.then(L.ui.hideModal)
									.catch(err => ui.addNotification(null, E('p', err.message)));
							} else {
								return ui.hideModal();
							}
						})
					}, [ _('Import') ])
				])
			])
		}
		ss.renderSectionAdd = function(/* ... */) {
			let el = form.GridSection.prototype.renderSectionAdd.apply(this, arguments),
				nameEl = el.querySelector('.cbi-section-create-name');

			ui.addValidator(nameEl, 'uciname', true, (v) => {
				let button = el.querySelector('.cbi-section-create > .cbi-button-add');
				let uciconfig = this.uciconfig || this.map.config;

				if (!v) {
					button.disabled = true;
					return true;
				} else if (uci.get(uciconfig, v)) {
					button.disabled = true;
					return _('Expecting: %s').format(_('unique UCI identifier'));
				} else {
					button.disabled = null;
					return true;
				}
			}, 'blur', 'keyup');

			el.appendChild(E('button', {
				'class': 'cbi-button cbi-button-add',
				'title': _('Import share links'),
				'click': ui.createHandlerFn(this, 'handleLinkImport')
			}, [ _('Import share links') ]));

			return el;
		}
		/* Import subscription links end */
		/* User nodes end */

		/* Subscription nodes start */
		for (const info of subinfo) {
			const tab = 'sub_hash_' + info.hash;
			s.tab(tab, (info.configured ? _('Sub (%s)') : _('Removed sub (%s)')).format(info.title));
			if (info.configured) {
				o = s.taboption(tab, form.Button, '_update_' + info.hash, _('Update nodes from subscriptions'));
				o.inputstyle = 'apply';
				o.inputtitle = function() {
					if (this.map.readonly) { this.readonly = true; return _('Read-only access'); }
					return _('Update this subscription');
				};
				o.onclick = function() {
					if (this.map.readonly) return;
					return runSubscriptionUpdate(info.hash).then(() => location.reload()).catch(err => {
						ui.addNotification(null, E('p', _('An error occurred during updating subscriptions: %s').format(err)));
					});
				};
			}
			o = s.taboption(tab, form.SectionValue, '_sub_' + tab, form.GridSection, 'node');
			ss = renderNodeSettings(o.subsection, data, features, main_node, routing_mode, nodeLabels);
			ss.addremove = !info.configured;
			if (!info.configured)
				ss.renderSectionAdd = () => E('div');
			ss.filter = function(section_id) {
				return subscriptionMatchesNode(data[0], section_id, info);
			}
		}
		/* Subscription nodes end */
		/* Node settings end */

		/* Subscriptions settings start */
		s.tab('subscription', _('Subscriptions'));

		o = s.taboption('subscription', form.Flag, 'auto_update', _('Auto update'),
			_('Auto update subscriptions and geodata.'));
		o.rmempty = false;

		o = s.taboption('subscription', form.ListValue, 'auto_update_time', _('Update time'));
		for (let i = 0; i < 24; i++)
			o.value(i, i + ':00');
		o.default = '2';
		o.depends('auto_update', '1');

		o = s.taboption('subscription', form.Flag, 'update_via_proxy', _('Update via proxy'),
			_('Update subscriptions via proxy.'));
		o.rmempty = false;

		o = s.taboption('subscription', form.DynamicList, 'subscription_url', _('Subscription URL-s'),
			_('Supports sing-box JSON nodes and groups, SIP008, and proxy share-link subscriptions. DNS and routing rules are not imported.'));

		o.validate = function(section_id, value) {
			if (!section_id || !value)
				return true;

			const values = this.getUIElement(section_id)?.getValue() || [value];
			const problem = validateSubscriptionURLs(values);
			if (problem?.code === 'duplicate')
				return _('Subscription URLs must be unique; changing the fragment does not create a new source.');
			if (problem)
				return _('Expecting: %s').format(_('valid HTTP or HTTPS URL'));

			return true;
		}

		o = s.taboption('subscription', form.ListValue, 'filter_nodes', _('Filter nodes'),
			_('Drop/keep specific nodes from subscriptions.'));
		o.value('disabled', _('Disable'));
		o.value('blacklist', _('Blacklist mode'));
		o.value('whitelist', _('Whitelist mode'));
		o.default = 'disabled';
		o.rmempty = false;

		o = s.taboption('subscription', form.DynamicList, 'filter_keywords', _('Filter keywords'),
			_('Drop/keep nodes that contain the specific keywords. Regex is supported.'));
		o.depends({'filter_nodes': 'disabled', '!reverse': true});

		o = s.taboption('subscription', form.Value, 'user_agent', _('User-Agent'));
		o.placeholder = 'Wget/1.21 (SFO, like v2rayN)';

		o = s.taboption('subscription', form.Flag, 'allow_insecure', _('Allow insecure'),
			_('Allow insecure connection by default when add nodes from subscriptions.') +
			'<br/>' +
			_('This is <strong>DANGEROUS</strong>, your traffic is almost like <strong>PLAIN TEXT</strong>! Use at your own risk!'));
		o.rmempty = false;
		o.onchange = allowInsecureConfirm;

		o = s.taboption('subscription', form.ListValue, 'packet_encoding', _('Default packet encoding'));
		o.value('', _('none'));
		o.value('packetaddr', _('packet addr (v2ray-core v5+)'));
		o.value('xudp', _('Xudp (Xray-core)'));

		o = s.taboption('subscription', form.Button, '_save_subscriptions', _('Save subscriptions settings'),
			_('NOTE: Save current settings before updating subscriptions.'));
		o.inputstyle = 'apply';
		o.inputtitle = _('Save current settings');
		o.onclick = function() {
			return this.map.save().then(() => {
				/* changes.apply() owns the checked-apply confirmation and final
				 * reload. Reloading here interrupts confirmation and rolls back. */
				ui.changes.apply(true);
			}, () => { /* Map.save() already displayed the failure. */ });
		}

		o = s.taboption('subscription', form.Button, '_update_subscriptions', _('Update nodes from subscriptions'));
		o.inputstyle = 'apply';
		o.inputtitle = function(section_id) {
			if (this.map.readonly) { this.readonly = true; return _('Read-only access'); }
			let sublist = uci.get(data[0], section_id, 'subscription_url') || [];
			if (sublist.length > 0) {
				return _('Update %s subscriptions').format(sublist.length);
			} else {
				this.readonly = true;
				return _('No subscription available')
			}
		}
		o.onclick = function() {
			if (this.map.readonly) return;
			return runSubscriptionUpdate().then(() => {
				return location.reload();
			}).catch((err) => {
				ui.addNotification(null, E('p', _('An error occurred during updating subscriptions: %s').format(err)));
				return this.map.reset();
			});
		}

		o = s.taboption('subscription', form.Button, '_remove_subscriptions', _('Remove all nodes from subscriptions'));
		o.inputstyle = 'reset';
		o.inputtitle = function() {
			const subnodes = subscriptionNodeIDs(uci.sections(data[0]));
			this.readonly = this.map.readonly || !subnodes.length;
			return this.map.readonly ? _('Read-only access') :
				subnodes.length ? _('Remove %s nodes').format(subnodes.length) : _('No subscription node');
		}
		o.onclick = function() {
			if (this.map.readonly) return;
			const subnodes = subscriptionNodeIDs(uci.sections(data[0]));

			const references = nodeReferences(uci.sections(data[0]), subnodes);
			if (references.length) {
				ui.addNotification(null, E('p', {}, _('These nodes are still referenced. Update these settings before removing them:') + ' ' + references.join('; ')), 'error');
				return;
			}
			return this.map.save().then(() => deleteNodesWithConfirmation(subnodes, ()=>{
					if(this.map.data?.unload){
						this.map.data.unload(data[0]);
						return this.map.data.load(data[0]).then(()=>this.map.reset?.());
					}
				}, err=>{
					if(this.map.data?.unload){
						this.map.data.unload(data[0]);
						return this.map.data.load(data[0]).then(()=>this.map.reset?.())
							.then(()=>ui.addNotification(null,E('p',{},err?.message || _('Removing the node failed. The node is still present in the configuration.')),'error'));
					}
					return ui.addNotification(null,E('p',{},err?.message || _('Removing the node failed. The node is still present in the configuration.')),'error');
				}));
		}
		/* Subscriptions settings end */

		return m.render();
	}
});
