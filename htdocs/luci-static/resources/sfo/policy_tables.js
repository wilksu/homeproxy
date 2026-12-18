/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require baseclass';
'require sfo.policy as policyUI';

const fieldNames = {
 final: _('Default DNS server'), strategy: _('DNS strategy'), reverse_mapping: _('DNS reverse mapping'),
 disable_cache: _('Disable DNS cache'), disable_expire: _('Disable cache expiry'), cache_capacity: _('DNS cache capacity'),
 optimistic: _('Optimistic DNS cache'), independent_cache: _('Independent DNS cache'), timeout: _('DNS timeout'), client_subnet: _('EDNS Client subnet'),
 tag: _('Tag'), type: _('Type'), server: _('Server address'), server_port: _('Port'), path: _('Path'),
 detour: _('Outbound'), domain_resolver: _('Domain resolver'), default_domain_resolver: _('Node domain resolver'),
 action: _('Action'), outbound: _('Outbound'), rule_set: _('Rule set'), rules: _('Rules'), mode: _('Mode'),
 format: _('Format'), url: _('Source URL'), http_client: _('HTTP client'), update_interval: _('Update interval'),
 inet4_range: _('IPv4 range'), inet6_range: _('IPv6 range'), invert: _('Invert match'), tls: _('TLS')
};
const actionNames = { route: _('Route'), reject: _('Reject'), resolve: _('Resolve'), 'route-options': _('Route options'), sniff: _('Sniff'), 'hijack-dns': _('Hijack DNS') };
const strategyChoices = ['prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only'];
const knownDnsKeys = new Set(['servers', 'rules', 'final', 'strategy', 'reverse_mapping', 'disable_cache', 'disable_expire', 'optimistic', 'cache_capacity', 'timeout', 'client_subnet']);
const durationPattern = /^([0-9]+(\.[0-9]+)?(ns|us|µs|ms|s|m|h))+$/;
const subnetPattern = /^([0-9]{1,3}(\.[0-9]{1,3}){3}(\/([0-9]|[12][0-9]|3[0-2]))?|[0-9a-fA-F:]*:[0-9a-fA-F:.]*(\/([0-9]|[1-9][0-9]|1[01][0-9]|12[0-8]))?)$/;
const typeNames = { udp: 'UDP', tcp: 'TCP', tls: 'TLS', https: 'HTTPS', fakeip: 'FakeIP', remote: _('Remote'), local: _('Local'), inline: _('Inline'), binary: _('Binary file'), source: _('Source file') };
const labelFor = (names, key) => Object.hasOwn(names, key) ? names[key] : key;
function valueText(value) {
 if (value === true) return _('Yes');
 if (value === false) return _('No');
 if (value == null) return '—';
 if (typeof value === 'object') return JSON.stringify(value);
 return String(value);
}
function missingTag(tag,labels={}) {
 const match=typeof tag==='string' && /^cfg-(.+)-out$/.exec(tag);
 return !!match && !Object.hasOwn(labels,match[1]);
}
function missingOutbounds(native,labels={}) {
 const missing=new Set();
 function visit(value,key,parent) {
  if(typeof value==='string' && (['outbound','detour','download_detour'].includes(key)||key==='final'&&parent==='route')){if(missingTag(value,labels))missing.add(value);}
  else if(Array.isArray(value))value.forEach(v=>visit(v,key,parent));
  else if(value&&typeof value==='object')Object.entries(value).forEach(([k,v])=>visit(v,k,key));
 }
 visit(native);return [...missing];
}
function outboundName(tag, labels = {}) {
 if (tag === 'direct-out') return _('Direct') + ' · ' + tag;
 if (tag === 'main-out') return _('Selected proxy') + ' · ' + tag;
 const id = typeof tag === 'string' && /^cfg-(.+)-out$/.exec(tag);
 return id && labels[id[1]] ? labels[id[1]] + ' · ' + tag : valueText(tag)+(missingTag(tag,labels)?' · '+_('Node is missing — rebind required'):'');
}
function address(server) {
 if (server.type === 'fakeip') return [server.inet4_range, server.inet6_range].filter(Boolean).join(' / ') || '—';
 if (server.type === 'local') return _('Local resolver');
 let host = server.server || server.address;
 if (!host) return '—';
 if (typeof host !== 'string') return valueText(host);
 if (host.includes(':') && !host.startsWith('[')) host = '[' + host + ']';
 return (server.type || 'udp') + '://' + host + (server.server_port ? ':' + server.server_port : '') + (server.path || '');
}
function globals(section, excluded) {
 return Object.fromEntries(Object.entries(section || {}).filter(([key]) => !excluded.includes(key)));
}
function ruleSetOutbound(set, policy, labels = {}) {
 if (!set || set.type !== 'remote') return '—';
 if (set.http_client) {
  const client = (policy.http_clients || []).find(item => item.tag === set.http_client);
  if (client?.detour) {
   const advanced = Object.keys(client).some(key => key !== 'tag' && key !== 'detour');
   return outboundName(client.detour, labels) + (advanced ? ' · ' + client.tag : '');
  }
  return client?.tag || set.http_client;
 }
 if (set.download_detour) return outboundName(set.download_detour, labels);
 return _('Default');
}
function project(tab, policy, labels = {}) {
 const row = (cells, native, title) => ({ cells, native, title });
 if (tab === 'routing_rule' || tab === 'dns_rule') {
  const dns = tab === 'dns_rule', section = dns ? policy.dns : policy.route;
  return {
   headings: ['#', _('Match'), _('Action'), dns ? _('DNS server') : _('Outbound')], longColumns: [1, 3], empty: _('No rules yet.'),
   rows: (section.rules || []).map((rule, i) => {
    const condition = globals(rule, ['action', 'outbound', 'server']);
    return row([i + 1, policyUI.describeMatch(condition), labelFor(actionNames, rule.action || 'route'),
     dns ? valueText(rule.server) : outboundName(rule.outbound, labels)], rule, (dns ? _('DNS rule') : _('Routing rule')) + ' ' + (i + 1));
   }),
   fallback: { label: dns ? _('Default DNS server') : _('Default outbound'), value: dns ? valueText(section.final) : outboundName(section.final, labels),
    native: globals(section, dns ? ['rules','servers'] : ['rules','rule_set']) }
  };
 }
 if (tab === 'dns_server') return {
  headings: [_('Tag'), _('Type'), _('Server address'), _('Outbound')], longColumns: [2, 3], empty: _('No DNS servers yet.'),
  rows: (policy.dns.servers || []).map(server => row([server.tag, labelFor(typeNames, server.type), address(server), server.detour ? outboundName(server.detour, labels) : _('Default')], server, _('DNS server') + ' · ' + (server.tag || '—')))
 };
 if (tab === 'ruleset') return {
  headings: [_('Tag'), _('Type'), _('Format'), _('Outbound'), _('Source')], longColumns: [3, 4], empty: _('No rule sets yet.'),
  rows: (policy.route.rule_set || []).map(set => row([set.tag, labelFor(typeNames, set.type), labelFor(typeNames, set.format) || '—',
   ruleSetOutbound(set, policy, labels),
   set.url || set.path || (Array.isArray(set.rules) ? _('Inline rules') + ': ' + set.rules.length : '—')],
   set, _('Rule set') + ' · ' + (set.tag || '—')))
 };
 const settings = globals(policy.dns, ['servers', 'rules']);
 const rows = Object.entries(settings).map(([key, value]) => row([labelFor(fieldNames, key), valueText(value)], { [key]: value }, labelFor(fieldNames, key)));
 if (policy.route.default_domain_resolver != null)
  rows.push(row([_('Node domain resolver'), valueText(policy.route.default_domain_resolver)], { default_domain_resolver: policy.route.default_domain_resolver }, _('Node domain resolver')));
 return { headings: [_('Setting'), _('Value')], longColumns: [0, 1], empty: _('No DNS settings yet.'), rows };
}
function renderDNSSettings(policy, labels, onView, actions) {
 const dns = policy.dns || {}, route = policy.route || {};
 const resolver = policyUI.readResolver(route.default_domain_resolver);
 const rawResolver = route.default_domain_resolver;
 const resolverHasExtra = rawResolver && typeof rawResolver === 'object' && Object.keys(rawResolver).some(k => k !== 'server' && k !== 'strategy');
 const optimisticObj = dns.optimistic && typeof dns.optimistic === 'object' && !Array.isArray(dns.optimistic) ? dns.optimistic : null;
 const optimisticEnabled = optimisticObj ? Boolean(optimisticObj.enabled) : Boolean(dns.optimistic);
 const optimisticHasExtra = optimisticObj && Object.keys(optimisticObj).some(k => k !== 'enabled');
 const extraDns = Object.fromEntries(Object.entries(dns).filter(([key]) => !knownDnsKeys.has(key)));
 const hasExtra = Object.keys(extraDns).length > 0 || resolverHasExtra || optimisticHasExtra;
 const viewButton = (title, native) => E('button', { type: 'button', class: 'btn cbi-button', click: event => onView(title, native, event.currentTarget) }, _('View'));
 const formRow = (title, controlNode, description, errorNode) => E('div', { class: 'cbi-value' }, [
  E('label', { class: 'cbi-value-title' }, title),
  E('div', { class: 'cbi-value-field' }, [
   controlNode,
   ...(errorNode ? [errorNode] : []),
   ...(description ? [E('div', { class: 'cbi-value-description' }, description)] : [])
  ])
 ]);
 if (!actions?.patchSettings) {
  const summary = { ...globals(dns, ['servers', 'rules']), ...(rawResolver != null ? { default_domain_resolver: rawResolver } : {}) };
  const rows = [
   formRow(_('Default DNS server'), E('span', {}, valueText(dns.final))),
   formRow(_('DNS strategy'), E('span', {}, dns.strategy || _('Core default'))),
   formRow(_('Node domain resolver'), E('span', {}, resolver.server || _('Not set'))),
   ...(resolver.strategy ? [formRow(_('Node domain strategy'), E('span', {}, resolver.strategy))] : []),
   formRow(_('DNS reverse mapping'), E('span', {}, dns.reverse_mapping == null ? _('Core default') : valueText(dns.reverse_mapping))),
   ...(dns.disable_cache != null ? [formRow(_('Disable DNS cache'), E('span', {}, valueText(dns.disable_cache)))] : []),
   ...(dns.disable_expire != null ? [formRow(_('Disable cache expiry'), E('span', {}, valueText(dns.disable_expire)))] : []),
   ...(dns.optimistic != null ? [formRow(_('Optimistic DNS cache'), E('span', {}, optimisticObj ? valueText(optimisticEnabled) : valueText(dns.optimistic)))] : []),
   ...(dns.cache_capacity != null ? [formRow(_('DNS cache capacity'), E('span', {}, valueText(dns.cache_capacity)))] : []),
   ...(dns.timeout != null ? [formRow(_('DNS timeout'), E('span', {}, valueText(dns.timeout)))] : []),
   ...(dns.client_subnet != null ? [formRow(_('EDNS Client subnet'), E('span', {}, valueText(dns.client_subnet)))] : []),
   ...Object.entries(extraDns).map(([k, v]) => formRow(labelFor(fieldNames, k), E('span', {}, valueText(v))))
  ];
  return E('div', { class: 'cbi-section-node sfo-dns-settings' }, [
   ...rows,
   E('div', { class: 'sfo-policy-tools' }, [viewButton(_('DNS Settings'), summary)])
  ]);
 }
 const serverTags = (dns.servers || []).map(server => server.tag).filter(Boolean);
 const selectControl = (current, choices, ariaLabel, onChange, disabled = false) => {
  const items = [...choices];
  if (current && !items.some(([val]) => val === current)) items.push([current, current + ' · ' + _('Existing native value')]);
  const select = E('select', {
   class: 'cbi-input-select', 'aria-label': ariaLabel, disabled: disabled ? '' : null,
   change: () => onChange(select.value)
  }, items.map(([val, text]) => E('option', { value: val, selected: val === (current ?? '') ? '' : null }, text)));
  select.value = current ?? '';
  return select;
 };
 const flagControl = (checked, ariaLabel, onChange, disabled = false) => {
  const input = E('input', {
   class: 'cbi-input-checkbox', type: 'checkbox', 'aria-label': ariaLabel,
   checked: checked ? '' : null, disabled: disabled ? '' : null,
   change: () => onChange(input.checked)
  });
  input.checked = Boolean(checked);
  return input;
 };
 const textControl = (key, current, placeholder, ariaLabel, validator, parseValue, disabled = false) => {
  const err = E('div', { class: 'sfo-field-error', role: 'alert', hidden: true });
  const input = E('input', {
   class: 'cbi-input-text', type: 'text', value: current != null ? String(current) : '',
   placeholder, 'aria-label': ariaLabel, disabled: disabled ? '' : null,
   input: () => {
    const raw = input.value.trim();
    const message = raw ? validator(raw) : '';
    err.textContent = message;
    err.hidden = !message;
    actions.setFieldError?.(key, message);
    if (!message) {
     actions.patchSettings([{ path: ['dns', key], ...(raw === '' ? { remove: true } : { value: parseValue(raw) }) }], { rerender: false });
    }
   }
  });
  return { input, err };
 };
 const cacheDisabled = dns.disable_cache === true;
 const capacity = textControl('cache_capacity', dns.cache_capacity, '1024', _('DNS cache capacity'),
  raw => /^[0-9]+$/.test(raw) ? '' : _('Enter a non-negative integer.'), raw => Number(raw), cacheDisabled);
 const timeout = textControl('timeout', dns.timeout, '5s', _('DNS timeout'),
  raw => durationPattern.test(raw) ? '' : _('Use a duration with unit, such as 5s or 500ms.'), raw => raw);
 const subnet = textControl('client_subnet', dns.client_subnet, '1.0.1.0/24', _('EDNS Client subnet'),
  raw => subnetPattern.test(raw) ? '' : _('Enter a valid IP address or CIDR prefix.'), raw => raw);
 const dnsChoices = serverTags.map(tag => [tag, tag]);
 const strategyList = [['', _('Core default')], ...strategyChoices.map(v => [v, v])];
 return E('div', { class: 'cbi-section-node sfo-dns-settings' }, [
  formRow(_('Default DNS server'), selectControl(dns.final || '', dnsChoices, _('Default DNS server'),
   val => val && actions.patchSettings([{ path: ['dns', 'final'], value: val }]))),
  formRow(_('DNS strategy'), selectControl(dns.strategy || '', strategyList, _('DNS strategy'),
   val => actions.patchSettings([{ path: ['dns', 'strategy'], ...(val ? { value: val } : { remove: true }) }]))),
  formRow(_('Node domain resolver'), selectControl(resolver.server, [['', _('Not set')], ...dnsChoices], _('Node domain resolver'),
   val => actions.patchSettings(policyUI.buildResolverPatch(['route', 'default_domain_resolver'], route.default_domain_resolver, val, val ? resolver.strategy : '')))),
  formRow(_('Node domain strategy'), selectControl(resolver.strategy, strategyList, _('Node domain strategy'),
   val => actions.patchSettings(policyUI.buildResolverPatch(['route', 'default_domain_resolver'], route.default_domain_resolver, resolver.server, val)), !resolver.server)),
  formRow(_('DNS reverse mapping'), flagControl(dns.reverse_mapping === true, _('DNS reverse mapping'),
   checked => actions.patchSettings([{ path: ['dns', 'reverse_mapping'], value: checked }]))),
  formRow(_('Disable DNS cache'), flagControl(cacheDisabled, _('Disable DNS cache'),
   checked => actions.patchSettings([{ path: ['dns', 'disable_cache'], ...(checked ? { value: true } : { remove: true }) }]))),
  formRow(_('Disable cache expiry'), flagControl(dns.disable_expire === true, _('Disable cache expiry'),
   checked => actions.patchSettings([{ path: ['dns', 'disable_expire'], ...(checked ? { value: true } : { remove: true }) }]), cacheDisabled)),
  formRow(_('Optimistic DNS cache'), flagControl(optimisticEnabled, _('Optimistic DNS cache'),
   checked => actions.patchSettings([{
    path: ['dns', 'optimistic'],
    ...(optimisticObj ? { value: { ...optimisticObj, enabled: checked } } : checked ? { value: true } : { remove: true })
   }]), cacheDisabled)),
  formRow(_('DNS cache capacity'), capacity.input, null, capacity.err),
  formRow(_('DNS timeout'), timeout.input, null, timeout.err),
  formRow(_('EDNS Client subnet'), subnet.input, null, subnet.err),
  ...(hasExtra ? [E('div', { class: 'sfo-policy-tools' }, [
   viewButton(_('Global DNS settings'), { ...extraDns, ...(resolverHasExtra ? { default_domain_resolver: rawResolver } : {}), ...(optimisticHasExtra ? { optimistic: optimisticObj } : {}) })
  ])] : [])
 ]);
}
function renderFallback(tab, policy, model, labels, viewButton, actions) {
 const isDNS = tab === 'dns_rule';
 const current = isDNS ? (policy.dns.final || '') : (policy.route.final || '');
 const hasMissing = !isDNS && missingOutbounds({ route: model.fallback.native }, labels).length > 0;
 if (!actions?.patchSettings) {
  return E('div', { class: 'sfo-policy-fallback' + (hasMissing ? ' sfo-missing-node' : '') }, [
   E('strong', {}, model.fallback.label + ': '),
   E('span', {}, model.fallback.value),
   viewButton(model.fallback.label, model.fallback.native)
  ]);
 }
 const choices = isDNS
  ? (policy.dns.servers || []).map(s => [s.tag, s.tag])
  : [['direct-out', _('Direct') + ' · direct-out'], ['main-out', _('Selected proxy') + ' · main-out'], ...Object.entries(labels).map(([id, label]) => ['cfg-' + id + '-out', label])];
 if (current && !choices.some(([val]) => val === current)) {
  choices.push([current, isDNS ? (current + ' · ' + _('Existing native value')) : outboundName(current, labels)]);
 }
 const select = E('select', {
  class: 'cbi-input-select sfo-fallback-select', 'aria-label': model.fallback.label,
  change: () => select.value && actions.patchSettings([{ path: isDNS ? ['dns', 'final'] : ['route', 'final'], value: select.value }])
 }, choices.map(([val, text]) => E('option', { value: val, selected: val === current ? '' : null }, text)));
 select.value = current;
 const extraNative = globals(model.fallback.native, isDNS ? ['final', 'strategy', 'reverse_mapping', 'disable_cache', 'disable_expire', 'optimistic', 'cache_capacity', 'timeout', 'client_subnet'] : ['final', 'default_domain_resolver']);
 return E('div', { class: 'sfo-policy-fallback' + (hasMissing ? ' sfo-missing-node' : '') }, [
  E('strong', {}, model.fallback.label + ': '),
  select,
  ...(Object.keys(extraNative).length ? [viewButton(model.fallback.label, model.fallback.native)] : [])
 ]);
}
function render(tab, policy, labels, onView, actions) {
 if (tab === 'dns') return renderDNSSettings(policy, labels, onView, actions);
 const model = project(tab, policy, labels);
 const viewButton = (title, native) => E('button', { type: 'button', class: 'btn cbi-button', click: event => onView(title, native, event.currentTarget) }, _('View'));
 const control = (text, action, disabled = false, label, extra = '') => E('button', { type: 'button', class: 'btn cbi-button' + (extra ? ' ' + extra : ''), disabled: disabled ? '' : null, 'aria-label': label, title: label, click: action }, text);
 const rowActions = (row, index) => {
  const buttons = [viewButton(row.title, row.native)];
  if (actions?.edit) {
   buttons.push(control(_('Edit'), event => actions.edit(tab, index, event.currentTarget), false, null, 'cbi-button-edit'));
   if (actions.remove) buttons.push(control(_('Delete'), event => actions.remove(tab, index, event.currentTarget), false, null, 'cbi-button-remove'),
    control('↑', () => actions.move(tab, index, -1), index === 0, _('Move up')),
    control('↓', () => actions.move(tab, index, 1), index === model.rows.length - 1, _('Move down')));
  }
  return E('div', { class: 'sfo-row-actions' }, buttons);
 };
 const cellClass = i => model.longColumns.includes(i) ? 'sfo-cell-long' : 'sfo-cell-short';
 const rowMissing = row => {
  if (missingOutbounds(row.native, labels).length) return true;
  if (tab === 'ruleset' && row.native?.http_client) {
   const client = (policy.http_clients || []).find(item => item.tag === row.native.http_client);
   if (client?.detour && missingTag(client.detour, labels)) return true;
  }
  return false;
 };
 const table = E('table', { class: 'table sfo-policy-table' + (actions ? ' sfo-policy-editable' : ''), 'data-policy-table': tab }, [
  E('thead', {}, E('tr', { class: 'tr table-titles' }, [...model.headings.map((label, i) => E('th', { class: 'th ' + cellClass(i), scope: 'col' }, label)), E('th', { class: 'th sfo-cell-short', scope: 'col' }, _('Details'))])),
  E('tbody', {}, model.rows.length ? model.rows.map((row, index) => E('tr', { class: 'tr'+(rowMissing(row)?' sfo-missing-node':'') }, [
   ...row.cells.map((value, i) => E('td', { class: 'td ' + cellClass(i) }, valueText(value))),
   E('td', { class: 'td sfo-cell-short' }, rowActions(row, index))
  ])) : [E('tr', { class: 'tr' }, E('td', { class: 'td sfo-empty-state', colspan: model.headings.length + 1 }, model.empty))])
 ]);
 return E('div', {}, [
  ...(actions && actions.add !== false ? [E('div', { class: 'sfo-policy-tools' }, control(_('Add'), event => actions.edit(tab, null, event.currentTarget), false, null, 'cbi-button-add'))] : []),
  E('div', { class: 'sfo-table-scroll' }, table),
  ...(model.fallback ? [renderFallback(tab, policy, model, labels, viewButton, actions)] : [])
 ]);
}
function detailTitle(key, path) {
 if (path.length === 0 && key === 'dns') return _('DNS Settings');
 if (path.length === 0 && key === 'route') return _('Routing Settings');
 if (key === 'servers' && path[0] === 'dns') return _('DNS Servers');
 if (key === 'rules' && path.length === 1 && path[0] === 'dns') return _('DNS Rules');
 if (key === 'rules' && path.length === 1 && path[0] === 'route') return _('Routing Rules');
 if (key === 'rule_set' && path.length === 1 && path[0] === 'route') return _('Rule sets');
 if (key === 'http_clients') return _('HTTP clients');
 if (key === 'final' && path[0] === 'route') return _('Default outbound');
 return labelFor(fieldNames, key);
}
function detailValue(value, labels, path = [], depth = 0) {
 if (value === null || typeof value !== 'object') {
  const key = path.at(-1);
  if (['outbound','detour','download_detour'].includes(key) || (key === 'final' && path[0] === 'route')) return E('span', {class:missingTag(value,labels)?'sfo-missing-node':null}, outboundName(value, labels));
  if (key === 'type' || key === 'format') return E('span', {}, Object.hasOwn(typeNames, value) ? typeNames[value] : valueText(value));
  if (key === 'action') return E('span', {}, Object.hasOwn(actionNames, value) ? actionNames[value] : valueText(value));
  return E('span', {}, valueText(value));
 }
 if (depth >= 8) return E('pre', {}, JSON.stringify(value, null, 2));
 if (Array.isArray(value)) {
  if (!value.length) return E('span', {}, _('Empty list'));
  const objects = value.every(item => item && typeof item === 'object' && !Array.isArray(item));
  const kind = path.at(-1) === 'servers' ? _('DNS server') : path.at(-1) === 'rule_set' ? _('Rule set') : path.at(-1) === 'http_clients' ? _('HTTP client') : path[0] === 'dns' ? _('DNS rule') : _('Routing rule');
  return E('ul', { class: objects ? 'sfo-detail-items' : null }, value.map((item, i) => E('li', {}, [
   ...(objects ? [E('h5', {}, kind + ' · ' + (item.tag || (i + 1)))] : []), detailValue(item, labels, [...path, i], depth + 1)
  ])));
 }
 const entries = Object.entries(value);
 const fields = entries => E('dl', { class: 'sfo-detail-fields' }, entries.flatMap(([key, entry]) => [E('dt', {}, detailTitle(key, path)), E('dd', {}, detailValue(entry, labels, [...path, key], depth + 1))]));
 if (path.length === 1 && ['dns', 'route'].includes(path[0])) {
  const arrays = path[0] === 'dns' ? ['servers', 'rules'] : ['rules', 'rule_set'];
  const global = entries.filter(([key]) => !arrays.includes(key));
  return E('div', {}, [fields(entries.filter(([key]) => arrays.includes(key))), ...(global.length ? [E('section', { class: 'sfo-detail-group' }, [E('h5', {}, path[0] === 'dns' ? _('Global DNS settings') : _('Global routing settings')), fields(global)])] : [])]);
 }
 return fields(entries);
}
function details(native, labels = {}) {
 return E('div', { class: 'sfo-policy-dialog' }, [detailValue(native, labels),
  E('details', {}, [E('summary', {}, _('Native JSON')), E('pre', { class: 'sfo-detail-json' }, JSON.stringify(native, null, 2))])
 ]);
}
return baseclass.extend({ project, render, details, missingTag, missingOutbounds });
