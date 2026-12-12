/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require baseclass';
'require sfo.policy as policyUI';

const fieldNames = {
 final: _('Default DNS server'), strategy: _('DNS strategy'), reverse_mapping: _('DNS reverse mapping'),
 disable_cache: _('Disable DNS cache'), disable_expire: _('Disable cache expiry'), cache_capacity: _('DNS cache capacity'),
 independent_cache: _('Independent DNS cache'), timeout: _('DNS timeout'), client_subnet: _('EDNS Client subnet'),
 tag: _('Tag'), type: _('Type'), server: _('Server address'), server_port: _('Port'), path: _('Path'),
 detour: _('Outbound'), domain_resolver: _('Domain resolver'), default_domain_resolver: _('Node domain resolver'),
 action: _('Action'), outbound: _('Outbound'), rule_set: _('Rule set'), rules: _('Rules'), mode: _('Mode'),
 format: _('Format'), url: _('Source URL'), http_client: _('HTTP client'), update_interval: _('Update interval'),
 inet4_range: _('IPv4 range'), inet6_range: _('IPv6 range'), invert: _('Invert match'), tls: _('TLS')
};
const actionNames = { route: _('Route'), reject: _('Reject'), 'route-options': _('Route options'), sniff: _('Sniff'), 'hijack-dns': _('Hijack DNS') };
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
  headings: [_('Tag'), _('Type'), _('Format'), _('Source')], longColumns: [3], empty: _('No rule sets yet.'),
  rows: (policy.route.rule_set || []).map(set => row([set.tag, labelFor(typeNames, set.type), labelFor(typeNames, set.format) || '—',
   set.url || set.path || (Array.isArray(set.rules) ? _('Inline rules') + ': ' + set.rules.length : '—')],
   set, _('Rule set') + ' · ' + (set.tag || '—')))
 };
 const settings = globals(policy.dns, ['servers', 'rules']);
 const rows = Object.entries(settings).map(([key, value]) => row([labelFor(fieldNames, key), valueText(value)], { [key]: value }, labelFor(fieldNames, key)));
 if (policy.route.default_domain_resolver != null)
  rows.push(row([_('Node domain resolver'), valueText(policy.route.default_domain_resolver)], { default_domain_resolver: policy.route.default_domain_resolver }, _('Node domain resolver')));
 return { headings: [_('Setting'), _('Value')], longColumns: [0, 1], empty: _('No DNS settings yet.'), rows };
}
function render(tab, policy, labels, onView, actions) {
 const model = project(tab, policy, labels);
 const viewButton = (title, native) => E('button', { type: 'button', class: 'btn cbi-button', click: event => onView(title, native, event.currentTarget) }, _('View'));
 const control = (text, action, disabled = false, label) => E('button', { type: 'button', class: 'btn cbi-button', disabled: disabled ? '' : null, 'aria-label': label, title: label, click: action }, text);
 const rowActions = (row, index) => {
  const buttons = [viewButton(row.title, row.native)];
  if (actions?.edit) {
   buttons.push(control(_('Edit'), event => actions.edit(tab, index, event.currentTarget)));
   if (tab !== 'dns' && actions.remove) buttons.push(control(_('Delete'), event => actions.remove(tab, index, event.currentTarget)),
    control('↑', () => actions.move(tab, index, -1), index === 0, _('Move up')),
    control('↓', () => actions.move(tab, index, 1), index === model.rows.length - 1, _('Move down')));
  }
  return E('div', { class: 'sfo-row-actions' }, buttons);
 };
 const cellClass = i => model.longColumns.includes(i) ? 'sfo-cell-long' : 'sfo-cell-short';
 const table = E('table', { class: 'table sfo-policy-table' + (actions ? ' sfo-policy-editable' : ''), 'data-policy-table': tab }, [
  E('thead', {}, E('tr', { class: 'tr table-titles' }, [...model.headings.map((label, i) => E('th', { class: 'th ' + cellClass(i), scope: 'col' }, label)), E('th', { class: 'th sfo-cell-short', scope: 'col' }, _('Details'))])),
  E('tbody', {}, model.rows.length ? model.rows.map((row, index) => E('tr', { class: 'tr'+(missingOutbounds(row.native,labels).length?' sfo-missing-node':'') }, [
   ...row.cells.map((value, i) => E('td', { class: 'td ' + cellClass(i) }, valueText(value))),
   E('td', { class: 'td sfo-cell-short' }, rowActions(row, index))
  ])) : [E('tr', { class: 'tr' }, E('td', { class: 'td sfo-empty-state', colspan: model.headings.length + 1 }, model.empty))])
 ]);
 return E('div', {}, [...(actions && actions.add !== false ? [E('div', { class: 'sfo-policy-tools' }, control(tab === 'dns' ? _('Edit DNS Settings') : _('Add'), event => tab === 'dns' ? actions.settings('dns_settings', event.currentTarget) : actions.edit(tab, null, event.currentTarget)))] : []), E('div', { class: 'sfo-table-scroll' }, table), ...(model.fallback ? [
  E('div', { class: 'sfo-policy-fallback'+(missingOutbounds({route:model.fallback.native},labels).length?' sfo-missing-node':'') }, [E('strong', {}, model.fallback.label + ': '), E('span', {}, model.fallback.value), viewButton(model.fallback.label, model.fallback.native), ...(actions?.settings ? [control(_('Edit'), event => actions.settings(tab === 'dns_rule' ? 'dns_settings' : 'route_settings', event.currentTarget))] : [])])
 ] : [])]);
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
