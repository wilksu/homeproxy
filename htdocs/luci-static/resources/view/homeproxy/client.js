/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require form';
'require network';
'require poll';
'require rpc';
'require uci';
'require ui';
'require homeproxy.policy as policyUI';
'require homeproxy.policy_tables as policyTables';
'require homeproxy.policy_draft as policyDraft';
'require homeproxy.policy_editor as policyEditor';
'require view';
'require homeproxy as hp';
'require tools.widgets as widgets';

const getServiceList = rpc.declare({ object: 'service', method: 'list', params: ['name'], expect: { '': {} } });
const getPolicies = rpc.declare({ object: 'luci.homeproxy', method: 'policy_get', params: ['profile', 'parameters'], expect: { '': {} } });
const profileNames = {
 global: _('Global proxy'),
 gfwlist: _('GFW domain list'),
 bypass_mainland_china: _('Bypass mainland China'),
 proxy_mainland_china: _('Only proxy mainland China'),
 custom: _('Custom policy')
};

function fullWidth(option) {
 const renderFrame = option.renderFrame;
 option.renderFrame = function(...args) {
  const frame = renderFrame.apply(this, args);
  frame.classList.add('hp-full-width');
  return frame;
 };
 return option;
}

function serviceState(response) {
 if (!response || typeof response !== 'object' || Array.isArray(response)) return 'unknown';
 return response.homeproxy?.instances?.['sing-box-c']?.running === true ? 'running' : 'stopped';
}

function statusText(state) {
 return state === 'running' ? _('Running') : state === 'stopped' ? _('Stopped') : _('Status unavailable');
}

function sourceHints(hosts) {
 const hints = { ipv4: new Map(), ipv6: new Map(), mac: new Map() };
 for (const [mac, host] of Object.entries(hosts || {})) {
  const addresses = { ipv4: L.toArray(host.ipaddrs || host.ipv4), ipv6: L.toArray(host.ip6addrs || host.ipv6) };
  for (const family of ['ipv4', 'ipv6']) for (const address of addresses[family])
   if (!hints[family].has(address)) hints[family].set(address, host.name ? address + ' (' + host.name + ')' : address);
  hints.mac.set(mac, mac + (host.name ? ' (' + host.name + ')' : addresses.ipv4[0] ? ' (' + addresses.ipv4[0] + ')' : ''));
 }
 return hints;
}

const proxyDNSChoices = [
 ['https://1.1.1.1/dns-query', _('Cloudflare DoH')],
 ['https://dns.alidns.com/dns-query', _('AliDNS DoH')],
 ['https://dns.google/dns-query', _('Google DoH')],
 ['1.1.1.1', _('Cloudflare DNS (1.1.1.1)')],
 ['8.8.8.8', _('Google DNS (8.8.8.8)')],
 ['223.5.5.5', _('AliDNS (223.5.5.5)')]
];
const directDNSChoices = [
 ['223.5.5.5', _('AliDNS (223.5.5.5)')],
 ['119.29.29.29', _('Tencent DNS (119.29.29.29)')],
 ['1.1.1.1', _('Cloudflare DNS (1.1.1.1)')],
 ['8.8.8.8', _('Google DNS (8.8.8.8)')],
 ['https://1.1.1.1/dns-query', _('Cloudflare DoH')]
];

return view.extend({
 load() {
  return Promise.all([
   uci.load('homeproxy'), hp.getBuiltinFeatures(),
   network.getHostHints().catch(() => ({ hosts: {} })),
   getServiceList('homeproxy').catch(() => null)
  ]);
 },
 render(data) {
  const config = 'homeproxy', features = data[1];
  const hints = sourceHints(data[2]?.hosts);
  const labels = Object.create(null), counts = Object.create(null), sources = Object.create(null);
  for (const source of hp.getSubscriptionInfo(config)) sources[source.hash] = source;
  uci.sections(config, 'node', node => {
   const source = sources[node.grouphash];
   let label = '[' + node.type + '] ' + (node.label || node['.name']);
   if (node.address) label += ' (' + node.address + (node.port ? ':' + node.port : '') + ')';
   if (source) label += ' — ' + source.title;
   labels[node['.name']] = label;
   counts[label] = (counts[label] || 0) + 1;
  });
  for (const id of Object.keys(labels)) if (counts[labels[id]] > 1) labels[id] += ' · ' + id.slice(-6);
  const m = new form.Map(config, _('HomeProxy'), _('Choose a routing policy, then set which traffic HomeProxy intercepts.'));
  const s = m.section(form.NamedSection, 'config', 'homeproxy');
  s.tab('basic', _('Routing Settings'));
  s.tab('routing_rule', _('Routing Rules'));
  s.tab('dns', _('DNS Settings'));
  s.tab('dns_server', _('DNS Servers'));
  s.tab('dns_rule', _('DNS Rules'));
  s.tab('ruleset', _('Rule Set'));
  s.tab('control', _('Access Control'));

  // Dependencies name their DOM section explicitly. Nested sections retain the
  // existing control/routing storage; config remains the root settings section.
  const field = (tab, widget, key, title, section = 'config', description, target = s) => {
   const option = tab == null ? target.option(widget, key, title, description) : target.taboption(tab, widget, key, title, description);
   option.ucisection = section;
   option.retain = true;
   // DummyValue.parse() otherwise invokes cfgvalue() again while saving. These
   // presentation-only widgets must keep their live DOM references on failure.
   if (widget === form.DummyValue) option.parse = () => Promise.resolve();
   return option;
  };
  let o = field('basic', form.Flag, 'enabled', _('Enable client'));
  o.rmempty = false;
  o = field('basic', form.ListValue, 'routing_mode', _('Policy'));
  for (const id of Object.keys(profileNames)) o.value(id, profileNames[id] + (id === 'custom' ? '' : ' · ' + _('Read only')));
  o.default = 'bypass_mainland_china'; o.rmempty = false;
  o = field('basic', hp.CBILazyListValue, 'main_node', _('Proxy node or group'), 'config',
   _('Use a Selector or URLTest group for automatic or manual proxy selection.'));
  o.value('nil', _('Not selected')); o.lazyChoices = labels;
  o.default = 'nil'; o.rmempty = false;
  for (const id of Object.keys(labels)) o.value(id, labels[id]);
  for (const [key, title, choices, fallback] of [
   ['dns_server', _('Proxy DNS address'), proxyDNSChoices, 'https://1.1.1.1/dns-query'],
   ['china_dns_server', _('Direct DNS address'), directDNSChoices, '223.5.5.5']
  ]) {
   o = field('basic', form.Value, key, title);
   for (const [address, label] of choices) o.value(address, label);
   o.default = fallback; o.rmempty = false;
   o.description = key === 'dns_server'
    ? _('Connects through the selected proxy. Choose a suggestion or enter an address.')
    : _('Connects directly. Choose a suggestion or enter an IP address or DNS URL.');
   o.depends({ 'homeproxy.config.routing_mode': /^(?!custom$).+/ });
  }

  o = field('basic', form.ListValue, 'proxy_mode', _('Interception backend'));
  o.value('redirect', _('Redirect TCP'));
  if (features.hp_has_tproxy) o.value('redirect_tproxy', _('Redirect TCP + TProxy UDP'));
  if (features.hp_has_tun && features.hp_has_ip_full) {
   o.value('redirect_tun', _('Redirect TCP + Tun UDP')); o.value('tun', _('Tun TCP/UDP'));
  }
  o.default = 'redirect_tproxy'; o.rmempty = false;
  o = field('basic', form.Flag, 'ipv6_support', _('IPv6 support')); o.rmempty = false;
  o = field('basic', form.DummyValue, '_custom_hint', _('DNS Settings'));
  o.depends('homeproxy.config.routing_mode', 'custom');
  o.cfgvalue = () => E('span', { class: 'hp-policy-hint' }, [
   E('span', {}, _('Configure custom DNS in') + ' '),
   ...[['dns', _('DNS Settings')], ['dns_server', _('DNS Servers')]].map(([tab, label]) => E('button', {
    type: 'button', class: 'btn cbi-button-link', click: () => m.root.querySelector('.cbi-tabmenu > [data-tab="' + tab + '"] > a')?.click()
   }, label))
  ]);

  let customDraft, draftError;
  try {
   customDraft = policyDraft.create(uci.get(config, 'policy', 'native'), {
    outbounds: () => ['direct-out', 'main-out', ...Object.keys(labels).map(id => 'cfg-' + id + '-out')],
    externalDNS: () => uci.sections(config, 'node').filter(node => node.node_domain_resolver).map(node => ({ name: node.label || node['.name'], resolver: node.node_domain_resolver }))
   });
  } catch (error) { draftError = error; }
  const parentParse = m.parse, parentSave = m.save, parentReset = m.reset;
  m.parse = function(...args) {
   try { if (customDraft?.dirty()) customDraft.validate(); }
   catch (error) { return Promise.reject(error); }
   return Promise.resolve(parentParse.apply(this, args)).then(result => {
    if (customDraft?.dirty()) this.data.set(config, 'policy', 'native', customDraft.serialize());
    return result;
   });
  };
  m.save = function(...args) {
   return Promise.resolve(parentSave.apply(this, args)).then(result => {
    customDraft?.markSaved();
    renderPanels(); return result;
   });
  };
  m.reset = function(...args) {
   if (customDraft) {
    customDraft.reset(); this.data.set(config, 'policy', 'native', customDraft.serialize());
   }
   schedulePreview(); return parentReset.apply(this, args);
  };
  window.addEventListener('beforeunload', event => {
   if (customDraft?.dirty()) { event.preventDefault(); event.returnValue = ''; }
  });

  const policyTabs = ['routing_rule', 'dns', 'dns_server', 'dns_rule', 'ruleset'];
  const panels = new Map();
  const optionValue = key => s.children.find(option => option.option === key).formvalue('config') ?? uci.get(config, 'config', key);
  const selectedProfile = () => optionValue('routing_mode') || 'bypass_mainland_china';
  function currentInput() {
   const profile = selectedProfile();
   const parameters = profile === 'custom' ? {} : Object.fromEntries(['dns_server', 'china_dns_server'].map(key => [key, optionValue(key) ?? '']));
   return { profile, parameters, key: JSON.stringify([profile, parameters, profile === 'custom' ? customDraft?.revision() : null]) };
  }
  let snapshot, snapshotKey, requestKey, previewError, previewTimer;
  const openDetails = (title, native, origin) => ui.showModal(title, [
   policyTables.details(native, labels), E('div', { class: 'right' }, E('button', { type: 'button', class: 'btn', click: () => { ui.hideModal(); origin?.focus(); } }, _('Close')))
  ], 'hp-policy-modal');
  function renderPanel(tab, panel) {
   panel.body.replaceChildren();
   if (previewError) { panel.status.textContent = _('Preview unavailable') + ': ' + previewError.message; return; }
   if (!snapshot || snapshotKey !== currentInput().key) { panel.status.textContent = _('Loading policy preview…'); return; }
   const profile = selectedProfile();
   panel.status.textContent = profileNames[profile] + (profile === 'custom' ? (customDraft?.dirty() ? ' · ' + _('Unsaved policy changes') : '') : ' · ' + _('Read only'));
   panel.body.appendChild(policyTables.render(tab, snapshot, labels, openDetails, editable() ? actions : null));
   panel.body.appendChild(E('div', { class: 'hp-policy-tools' }, [
    E('button', { type: 'button', class: 'btn', click: event => policyEditor.openOperations({
     model: customDraft, labels, profileNames, snapshot: policyDraft.clone(snapshot), isCustom: editable, onCommit: edited, origin: event.currentTarget,
     parameters: () => Object.fromEntries(['dns_server', 'china_dns_server'].map(key => [key, optionValue(key) ?? ''])), getPreset: getPolicies
    }) }, _('Policy operations')),
    E('button', { type: 'button', class: 'btn', click: event => openDetails(_('Native policy'), snapshot, event.currentTarget) }, _('View native policy'))
   ]));
  }
  function renderPanels() { for (const [tab, panel] of panels) renderPanel(tab, panel); }
  const editable = () => selectedProfile() === 'custom' && m.readonly !== true && !!customDraft;
  function edited() {
   previewRequest.invalidate(); snapshot = customDraft.read(); snapshotKey = currentInput().key; requestKey = null; previewError = null;
   renderPanels();
  }
  const failure = error => ui.addNotification(null, E('p', {}, error.message), 'error');
  function edit(kind, index, origin) {
   if (!editable()) return;
   const model = customDraft;
   policyEditor.open({ kind, index, model, labels, origin, onCommit: edited, isCustom: () => editable() && model === customDraft }).catch(failure);
  }
  const actions = {
   edit: (tab, index, origin) => edit(tab === 'dns' ? 'dns_settings' : tab, index, origin),
   settings: (kind, origin) => edit(kind, null, origin),
   move(tab, index, direction) {
    if (!editable()) return;
    try { customDraft.move(tab, index, direction); edited(); } catch (error) { failure(error); }
   },
   remove(tab, index, origin) {
    if (!editable()) return;
    const model = customDraft, revision = model.revision();
    const error = E('p', { class: 'hp-editor-error', role: 'alert' });
    const close = () => { ui.hideModal(); origin?.focus(); };
    ui.showModal(_('Delete policy item?'), [E('p', {}, _('This changes the draft only. Referenced items cannot be deleted.')), error,
     E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: close }, _('Cancel')),
      E('button', { type: 'button', class: 'btn cbi-button-negative', click: () => {
       try {
        if (!editable() || model !== customDraft || revision !== model.revision()) throw new Error(_('The policy changed. Reopen this editor.'));
        model.remove(tab, index); edited(); close();
       } catch (failure) { error.textContent = failure.message; }
      } }, _('Delete'))])
    ]);
   }
  };
  const previewRequest = policyUI.latestPreview(getPolicies, policy => {
   snapshot = policy; snapshotKey = requestKey; previewError = null; renderPanels();
  }, error => { requestKey = null; snapshot = null; previewError = error; renderPanels(); });
  function policyTabVisible() {
   return policyTabs.some(tab => m.root?.querySelector('[data-tab="' + tab + '"][data-tab-title]')?.getAttribute('data-tab-active') === 'true');
  }
  function ensurePreview() {
   const input = currentInput();
   if (input.profile === 'custom') {
    previewRequest.invalidate(); requestKey = null;
    if (draftError) { snapshot = null; previewError = draftError; }
    else { snapshot = customDraft.read(); snapshotKey = input.key; previewError = null; }
    renderPanels(); return;
   }
   if (snapshot && snapshotKey === input.key) return;
   if (requestKey === input.key) return;
   previewError = null; requestKey = input.key; renderPanels();
   previewRequest.load(input.profile, input.parameters);
  }
  function schedulePreview() {
   previewRequest.invalidate(); snapshot = null; snapshotKey = null; requestKey = null; previewError = null;
   renderPanels(); clearTimeout(previewTimer);
   previewTimer = setTimeout(() => { if (policyTabVisible()) ensurePreview(); }, 350);
  }
  for (const tab of policyTabs) {
   o = fullWidth(field(tab, form.DummyValue, '_policy_' + tab, ''));
   o.cfgvalue = () => {
    const panel = { status: E('p', { class: 'hp-preview-message', role: 'status', 'aria-live': 'polite' }), body: E('div', { class: 'hp-policy-panel-body' }) };
    panels.set(tab, panel); renderPanel(tab, panel);
    return E('div', { class: 'hp-policy-workspace' }, [panel.status, panel.body]);
   };
  }

  // The subsection binds its DOM IDs and storage to the existing control section.
  o = fullWidth(s.taboption('control', form.SectionValue, '_control', form.NamedSection, 'control', 'homeproxy'));
  const access = o.subsection;
  access.addremove = false;
  access.tab('interface', _('Interface Control'));
  access.tab('sources', _('Source device selection'));
  access.tab('destinations', _('Destination bypass'));
  const controlField = (tab, widget, key, title, description) => field(tab, widget, key, title, 'control', description, access);

  o = controlField('interface', widgets.DeviceSelect, 'listen_interfaces', _('Listen interfaces'));
  o.multiple = true; o.noaliases = true;
  o.description = _('Process forwarded traffic arriving through these devices. Empty means no interface restriction.');
  o = controlField('interface', widgets.DeviceSelect, 'bind_interface', _('Default egress interface'));
  o.noaliases = true;
  o.description = _('Bind core-created outbound connections to this device. Empty enables automatic detection.');
  o = controlField('interface', form.Flag, 'proxy_self', _('Intercept router traffic'));
  o.default = '1'; o.rmempty = false;

  o = controlField('sources', form.ListValue, 'lan_proxy_mode', _('Source device selection'));
  o.value('disabled', _('All source devices')); o.value('listed_only', _('Only listed source devices')); o.value('except_listed', _('Exclude listed source devices'));
  o.default = 'disabled'; o.rmempty = false;
  o.description = _('Select devices by name, or enter IP addresses, CIDR networks or MAC addresses.');
  for (const [prefix, selection] of [['lan_proxy', 'listed_only'], ['lan_direct', 'except_listed']]) {
   for (const [family, datatype] of [['ipv4', 'or(ip4addr,cidr4)'], ['ipv6', 'or(ip6addr,cidr6)'], ['mac', 'macaddr']]) {
    const key = prefix + (family === 'mac' ? '_mac_addrs' : '_' + family + '_ips');
    o = controlField('sources', form.DynamicList, key, family === 'mac' ? _('Source MAC addresses') : _('Source addresses') + ' · ' + (family === 'ipv4' ? 'IPv4' : 'IPv6'));
    o.datatype = datatype;
    o.depends({ 'homeproxy.control.lan_proxy_mode': selection, ...(family === 'ipv6' ? { 'homeproxy.config.ipv6_support': '1' } : {}) });
    for (const [address, label] of hints[family]) o.value(address, label);
   }
  }
  for (const [family, datatype] of [['ipv4', 'or(ip4addr,cidr4)'], ['ipv6', 'or(ip6addr,cidr6)']]) {
   o = controlField('destinations', form.DynamicList, 'bypass_' + family, _('Destination bypass') + ' · ' + (family === 'ipv4' ? 'IPv4' : 'IPv6'));
   o.datatype = datatype;
   if (family === 'ipv6') o.depends('homeproxy.config.ipv6_support', '1');
   o.description = _('Single IP addresses or CIDR networks. These destinations bypass all core rules.');
  }
  o = controlField('destinations', form.Flag, 'bypass_cn_traffic', _('Bypass China IP ranges before core routing'));
  o.rmempty = false;
  o.description = _('Optional performance optimization. Uses the shared binary China IP resource. Domain proxy or reject rules cannot override this exclusion.');

  o = fullWidth(s.taboption('basic', form.SectionValue, '_connection', form.NamedSection, 'routing', 'homeproxy'));
  const connection = o.subsection;
  connection.addremove = false;
  const connectionRender = o.renderWidget;
  o.renderWidget = function(...args) {
   return Promise.resolve(connectionRender.apply(this, args)).then(node => E('details', { class: 'hp-connection-settings' }, [
    E('summary', {}, _('Connection & Transport')), node
   ]));
  };
  const connectionField = (widget, key, title, section = 'routing', description) => field(null, widget, key, title, section, description, connection);
  o = connectionField(form.Flag, 'sniff', _('Protocol sniffing'), 'config'); o.default = '1'; o.rmempty = false;
  o.description = _('Recover domain information from supported protocols. DNS reverse mapping also supplies domains; encrypted or IP-only traffic may require IP rules.');
  o = connectionField(form.ListValue, 'log_level', _('Log level'), 'config');
  for (const [level, title] of [['trace', _('Trace')], ['debug', _('Debug')], ['info', _('Info')], ['warn', _('Warning')], ['error', _('Error')], ['fatal', _('Fatal')]]) o.value(level, title);
  o.default = 'warn';
  o = fullWidth(connectionField(form.DummyValue, '_heading_transport', ''));
  o.cfgvalue = () => E('h3', {}, _('Transport settings'));
  for (const mode of ['redirect_tproxy', 'redirect_tun', 'tun']) o.depends('homeproxy.config.proxy_mode', mode);
  o = connectionField(form.ListValue, 'tcpip_stack', _('TCP/IP stack'), 'routing');
  o.value('system', _('System'));
  if (features.with_gvisor) { o.value('mixed', _('Mixed')); o.value('gvisor', 'gVisor'); }
  o.default = 'system';
  o.depends('homeproxy.config.proxy_mode', 'redirect_tun'); o.depends('homeproxy.config.proxy_mode', 'tun');
  o.description = _('System uses the operating system network stack; mixed and gVisor require the corresponding core support.');
  for (const fieldName of ['udp_mapping', 'udp_filtering']) {
   o = connectionField(form.ListValue, fieldName, fieldName === 'udp_mapping' ? _('UDP NAT mapping') : _('UDP NAT filtering'), 'routing');
   o.value('endpoint_independent', _('Endpoint independent'));
   o.value('address_dependent', _('Address dependent'));
   o.value('address_and_port_dependent', _('Address and port dependent'));
   o.default = 'endpoint_independent';
   o.description = fieldName === 'udp_mapping'
    ? _('Controls whether UDP mappings are shared across destinations.')
    : _('Controls which remote addresses may send replies through a UDP mapping.');
   for (const mode of ['redirect_tproxy', 'redirect_tun', 'tun']) o.depends('homeproxy.config.proxy_mode', mode);
  }
  for (const [key, title, hint] of [['udp_timeout', _('UDP NAT expiration time'), '300'], ['udp_nat_max', _('Maximum UDP sessions'), '0']]) {
   o = connectionField(form.Value, key, title, 'routing'); o.datatype = 'uinteger'; o.placeholder = hint;
   o.description = key === 'udp_timeout' ? _('Idle timeout in seconds. Empty uses 300 seconds.') : _('Empty or 0 lets the core choose a session limit.');
   for (const mode of ['redirect_tproxy', 'redirect_tun', 'tun']) o.depends('homeproxy.config.proxy_mode', mode);
  }

  let state = serviceState(data[3]);
  const status = E('strong', { id: 'service_status', role: 'status', 'aria-live': 'polite', 'data-state': state }, statusText(state));
  poll.add(() => getServiceList('homeproxy').then(response => {
   const next = serviceState(response);
   if (next !== state) { status.textContent = statusText(next); status.dataset.state = next; state = next; }
  }).catch(() => {
   if (state !== 'unknown') { state = 'unknown'; status.textContent = statusText(state); status.dataset.state = state; }
  }), 5);
  return m.render().then(formNode => {
   const root = E('div', { id: 'homeproxy-client' }, [
   E('link', { rel: 'stylesheet', href: L.resource('view/homeproxy/client.css') + (L.env.resource_version ? '?v=' + encodeURIComponent(L.env.resource_version) : '') }),
   E('div', { id: 'status_bar', class: 'hp-status-bar' }, [
    E('div', {}, [E('span', {}, _('HomeProxy client') + ' · '), status, E('span', { class: 'hp-core-version' }, 'sing-box ' + (features.version || '—'))]),
    E('a', { href: L.url('admin/services/homeproxy/status') }, _('Diagnostics'))
   ]), formNode
   ]);
   // LuCI's tab event does not bubble. Capture it so lazy previews also work
   // after Map.save() rebuilds the tab panes without replacing this root.
   root.addEventListener('cbi-tab-active', event => {
    if (policyTabs.includes(event.target.getAttribute('data-tab'))) ensurePreview();
   }, true);
   for (const eventName of ['input', 'widget-change']) root.addEventListener(eventName, event => {
    if (event.target.closest('[data-name="dns_server"], [data-name="china_dns_server"], [data-name="routing_mode"]')) schedulePreview();
   });
   return root;
  });
 }
});
