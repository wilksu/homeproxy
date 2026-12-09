/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require baseclass';
'require form';
'require ui';
'require homeproxy as hp';
'require homeproxy.policy_draft as policyDraft';
'require homeproxy.policy_tables as policyTables';

const titles = { routing_rule: _('Routing rule'), dns_rule: _('DNS rule'), dns_server: _('DNS server'), ruleset: _('Rule set'), dns_settings: _('DNS Settings'), route_settings: _('Default outbound') };
function descriptors(kind, original, policy, labels) {
 const fields = [];
 const add = (path, title, type = 'string', extra = {}) => fields.push({ path: path.split('.'), title, type, ...extra });
 const choices = values => values.map(value => [value, value]);
 const dns = choices((policy.dns.servers || []).map(server => server.tag));
 const outbounds = [['direct-out', _('Direct') + ' · direct-out'], ['main-out', _('Selected proxy') + ' · main-out'], ...Object.entries(labels).map(([id, label]) => ['cfg-' + id + '-out', label])];
 const bool = (path, title) => add(path, title, 'boolean');
 if (kind === 'dns_settings') {
  add('dns.final', _('Default DNS server'), 'choice', { choices: dns, required: true });
  const resolver = original.route.default_domain_resolver;
  add('route.default_domain_resolver' + (resolver && typeof resolver === 'object' ? '.server' : ''), _('Node domain resolver'), 'choice', { choices: dns });
  add('dns.strategy', _('DNS strategy'), 'choice', { choices: choices(['prefer_ipv4','prefer_ipv6','ipv4_only','ipv6_only']) });
  bool('dns.reverse_mapping', _('DNS reverse mapping')); bool('dns.disable_cache', _('Disable DNS cache'));
  bool('dns.disable_expire', _('Disable cache expiry')); bool('dns.independent_cache', _('Independent DNS cache'));
  add('dns.cache_capacity', _('DNS cache capacity'), 'number', { datatype: 'uinteger' });
  add('dns.timeout', _('DNS timeout')); add('dns.client_subnet', _('EDNS Client subnet'), 'string', { datatype: 'or(cidr,ipaddr)' });
 } else if (kind === 'route_settings') {
  add('route.final', _('Default outbound'), 'choice', { choices: outbounds, required: true });
 } else if (kind === 'routing_rule' || kind === 'dns_rule') {
  const isDNS = kind === 'dns_rule';
  add('action', _('Action'), 'choice', { choices: [['route',_('Route')],['reject',_('Reject')]], defaultValue: 'route', required: true });
  add(isDNS ? 'server' : 'outbound', isDNS ? _('DNS server') : _('Outbound'), 'choice', { choices: isDNS ? dns : outbounds,
   description: _('Required for routing actions. Leave empty for reject actions.') });
  bool('invert', _('Invert match'));
  if (original.type === 'logical') {
   add('mode', _('Mode'), 'choice', { choices: [['and',_('All of')],['or',_('Any of')]], required: true });
  } else if (!original.type || original.type === 'default') {
   for (const [path, title, datatype] of [
    ['domain',_('Domain')],['domain_suffix',_('Domain suffix')],['domain_keyword',_('Domain keyword')],['domain_regex',_('Domain regular expression')],
    ['ip_cidr',_('Destination IP / CIDR'),'or(ipaddr,cidr)'],['source_ip_cidr',_('Source IP / CIDR'),'or(ipaddr,cidr)'],
    ['port',_('Destination port'),'port'],['port_range',_('Destination port range')],['source_port',_('Source port'),'port'],['source_port_range',_('Source port range')]
   ]) add(path, title, path === 'port' || path === 'source_port' ? 'number-list' : 'list', { datatype });
   add('rule_set', _('Rule sets'), 'multi', { choices: choices((policy.route.rule_set || []).map(set => set.tag)) });
   add('network', _('Transport protocol'), 'multi', { choices: choices(['tcp','udp']) });
   add('protocol', _('Application protocol'), 'multi', { choices: choices(['http','tls','quic','dns','ssh','stun','bittorrent']) });
   if (isDNS) add('query_type', _('DNS query type'), 'list');
  }
 } else if (kind === 'dns_server') {
  add('tag', _('Tag'), 'string', { required: true });
  add('type', _('Type'), 'choice', { choices: [['udp','UDP'],['tcp','TCP'],['tls','TLS'],['https','HTTPS'],['local',_('Local')],['fakeip','FakeIP']], required: true });
  add('server', _('Server address')); add('server_port', _('Port'), 'number', { datatype: 'port' });
  add('path', _('Path')); add('detour', _('Outbound'), 'choice', { choices: outbounds });
  const resolver = original.domain_resolver;
  add('domain_resolver' + (resolver && typeof resolver === 'object' ? '.server' : ''), _('Domain resolver'), 'choice', { choices: dns });
  bool('tls.enabled', _('Enable TLS')); add('tls.server_name', _('TLS server name')); bool('tls.insecure', _('Allow insecure'));
  add('inet4_range', _('IPv4 range'), 'string', { datatype: 'cidr4' }); add('inet6_range', _('IPv6 range'), 'string', { datatype: 'cidr6' });
 } else if (kind === 'ruleset') {
  add('tag', _('Tag'), 'string', { required: true });
  add('type', _('Type'), 'choice', { choices: [['remote',_('Remote')],['local',_('Local')]], required: true });
  add('format', _('Format'), 'choice', { choices: [['binary',_('Binary file')],['source',_('Source file')]] });
  add('url', _('Source URL')); add('path', _('Path')); add('update_interval', _('Update interval'));
  add('http_client', _('HTTP client'), 'choice', { choices: choices((policy.http_clients || []).map(client => client.tag)) });
 }
 return fields;
}
function encode(field, native) {
 if (field.type === 'boolean') return native === true ? '1' : native === false ? '0' : '';
 if (['list','multi','number-list'].includes(field.type)) return native == null ? [] : (Array.isArray(native) ? native : [native]).map(String);
 return native == null ? field.defaultValue ?? '' : String(native);
}
function decode(field, value, native) {
 if (Array.isArray(value)) {
  if (!value.length) return { remove: true };
  const list = field.type === 'number-list' ? value.map(Number) : value.map(String);
  return { value: !Array.isArray(native) && native != null && list.length === 1 ? list[0] : list };
 }
 if (value == null || String(value).trim() === '') return { remove: true };
 return { value: field.type === 'boolean' ? value === '1' : field.type === 'number' ? Number(value) : String(value) };
}
function changes(fields, values, initial, original) {
 return fields.flatMap((field, index) => {
  if (JSON.stringify(values[index]) === JSON.stringify(initial[index])) return [];
  return [{ path: field.path, ...decode(field, values[index], policyDraft.get(original, field.path)) }];
 });
}
function defaultRow(kind) {
 return kind === 'dns_server' ? { type: 'udp' } : kind === 'ruleset' ? { type: 'remote', format: 'binary' } : { action: 'route' };
}
function open(context) {
 const { kind, index, model, labels = {}, onCommit, isCustom, origin } = context;
 if (!isCustom()) return Promise.reject(new Error(_('This policy is read only.')));
 const settings = kind === 'dns_settings' || kind === 'route_settings';
 const policy = model.read(), revision = model.revision();
 const original = settings ? policy : index == null ? defaultRow(kind) : model.row(kind, index);
 const fields = descriptors(kind, original, policy, labels), data = {};
 fields.forEach((field, i) => { data['f' + i] = encode(field, policyDraft.get(original, field.path)); });
 // JSONMap may add section metadata: it receives a flat adapter, never native objects.
 const map = new form.JSONMap({ edit: data });
 const section = map.section(form.NamedSection, 'edit', 'edit'); section.addremove = false;
 fields.forEach((field, i) => {
  const widget = field.type === 'list' || field.type === 'number-list' ? form.DynamicList : field.type === 'multi' ? (field.choices?.length ? form.MultiValue : form.DynamicList) : field.type === 'choice' || field.type === 'boolean' ? hp.CBILazyListValue : form.Value;
  const option = section.option(widget, 'f' + i, field.title, field.description);
  option.rmempty = !field.required; option.retain = true;
  if (field.datatype) option.datatype = field.datatype;
  if (field.type === 'boolean') { option.value('', _('Core default')); option.value('1', _('Yes')); option.value('0', _('No')); }
  else if (field.choices) {
   if (!field.required && field.type === 'choice') option.value('', _('Not set'));
   for (const [value, label] of field.choices) option.value(value, label);
   for (const value of (Array.isArray(data['f' + i]) ? data['f' + i] : [data['f' + i]]))
    if (value && !option.keylist.includes(value)) option.value(value, value + ' · ' + _('Existing native value'));
  }
  field.option = option;
 });
 return map.render().then(node => {
  const initial = fields.map(field => policyDraft.clone(field.option.formvalue('edit')));
  const error = E('p', { class: 'hp-editor-error', role: 'alert' });
  const close = () => { ui.hideModal(); origin?.focus(); };
  const confirm = E('button', { type: 'button', class: 'btn cbi-button-action', click: async () => {
   error.textContent = ''; confirm.disabled = true;
   try {
    if (!isCustom() || revision !== model.revision()) throw new Error(_('The policy changed. Reopen this editor.'));
    map.checkDepends(); await map.parse();
    const operations = changes(fields, fields.map(field => field.option.formvalue('edit')), initial, original);
    if (settings) model.settings(operations);
    else if (index == null) model.add(kind, policyDraft.patch(original, operations));
    else model.edit(kind, index, operations);
    onCommit(); close();
   } catch (failure) { error.textContent = failure.message; }
   finally { confirm.disabled = false; }
  } }, _('Confirm'));
  ui.showModal((index == null && !settings ? _('Add') + ' · ' : _('Edit') + ' · ') + titles[kind], [
   E('div', { class: 'hp-policy-editor' }, [E('p', {}, _('Confirm updates this draft only. Use the page Save button to persist changes.')),
    ...(original.type === 'logical' || (original.type && !['default','udp','tcp','tls','https','local','fakeip','remote'].includes(original.type)) ? [E('p', {}, _('Advanced conditions and fields are preserved.'))] : []),
    node, error, ...(!settings ? [E('button', { type: 'button', class: 'btn', click: async () => {
     try {
      if (!isCustom() || revision !== model.revision()) throw new Error(_('The policy changed. Reopen this editor.'));
      const operations = changes(fields, fields.map(field => field.option.formvalue('edit')), initial, original);
      const candidate = policyDraft.patch(original, operations);
      openJSON({ title: _('Native content') + ' · ' + titles[kind], source: JSON.stringify(candidate, null, 2), origin,
       isCurrent: () => isCustom() && revision === model.revision(), check: value => model.checkRow(kind, index, value),
       commit: value => { model.replaceRow(kind, index, value); onCommit(); } });
     } catch (failure) { error.textContent = failure.message; }
    } }, _('Edit native content'))] : []),
    E('details', {}, [E('summary', {}, _('Original native fields')), policyTables.details(original, labels)])]),
   E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: close }, _('Cancel')), confirm])
  ], 'hp-policy-modal');
 });
}
// Native editors are detached text buffers. Neither checking nor formatting mutates a draft.
function openJSON(context) {
 const { title, source, check, commit, readonly = false, origin, isCurrent = () => true } = context;
 let timer, closed = false;
 const textarea = E('textarea', { id: 'hp-native-content', rows: 22, wrap: 'off', spellcheck: 'false', readonly: readonly ? '' : null });
 textarea.value = source;
 const status = E('p', { class: 'hp-native-status', role: 'status', 'aria-live': 'polite' });
 const close = () => { closed = true; clearTimeout(timer); ui.hideModal(); origin?.focus(); };
 const parse = () => {
  const value = JSON.parse(textarea.value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(_('Expected an object.'));
  check?.(value); return value;
 };
 const inspect = () => {
  if (closed || readonly) return;
  try {
   parse(); status.textContent = _('JSON structure and references checked. sing-box validates the complete configuration when applied.');
   status.dataset.state = 'valid'; confirm.disabled = false;
  } catch (error) {
   status.textContent = _('JSON check failed') + ': ' + error.message;
   status.dataset.state = 'invalid'; confirm.disabled = true;
  }
 };
 const confirm = E('button', { type: 'button', class: 'btn cbi-button-action', click: () => {
  try {
   if (closed || !isCurrent()) throw new Error(_('The policy changed. Reopen this editor.'));
   commit(parse()); close();
  } catch (error) { status.dataset.state = 'invalid'; status.textContent = error.message; }
 } }, _('Confirm'));
 textarea.addEventListener('input', () => {
  clearTimeout(timer); confirm.disabled = true;
  status.dataset.state = 'checking'; status.textContent = _('Checking JSON…');
  timer = setTimeout(inspect, 250);
 });
 const format = E('button', { type: 'button', class: 'btn', click: () => {
  try { textarea.value = JSON.stringify(JSON.parse(textarea.value), null, 2); inspect(); }
  catch (error) { status.dataset.state = 'invalid'; status.textContent = error.message; confirm.disabled = true; }
 } }, _('Format JSON'));
 ui.showModal(title, [E('div', { class: 'hp-policy-editor hp-native-editor' }, [
  E('p', {}, readonly ? _('This policy is read only.') : _('Confirm updates this draft only. Use the page Save button to persist changes.')),
  E('label', { for: 'hp-native-content', class: 'hp-native-label' }, _('Native JSON')), textarea,
  ...(readonly ? [] : [status, E('div', { class: 'hp-policy-tools' }, format)])
 ]), E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: close }, readonly ? _('Close') : _('Cancel')), ...(readonly ? [] : [confirm])])], 'hp-policy-modal');
 inspect();
}
function openOperations(context) {
 const { model, labels, profileNames, parameters, getPreset, isCustom, onCommit, origin, snapshot } = context;
 let closed = false;
 const close = () => { closed = true; ui.hideModal(); origin?.focus(); };
 const custom = isCustom(), revision = model?.revision();
 const current = () => isCustom() && model?.revision() === revision;
 const status = E('p', { class: 'hp-editor-error', role: 'alert' });
 const native = E('button', { type: 'button', class: 'btn', click: () => {
  closed = true;
  openJSON({ title: custom ? _('Edit native policy') : _('View native policy'), source: JSON.stringify(custom ? model.read() : snapshot, null, 2), readonly: !custom,
   origin, isCurrent: current, check: value => model.check(value), commit: value => { model.replace(value); onCommit(); } });
 } }, custom ? _('View / edit native JSON') : _('View native policy'));
 const content = [E('p', {}, custom ? _('Policy operations change the draft only. Save the page to persist changes.') : _('Switch to Custom policy to edit or import a preset.')), native];
 if (custom) {
  const select = E('select', { class: 'cbi-input-select', id: 'hp-import-profile' }, Object.entries(profileNames).filter(([id]) => id !== 'custom').map(([id, name]) => E('option', { value: id }, name)));
  select.value = 'bypass_mainland_china';
  const load = E('button', { type: 'button', class: 'btn', click: async () => {
   const profile = select.value; load.disabled = true; select.disabled = true; status.textContent = _('Loading policy preview…');
   try {
    const result = await getPreset(profile, parameters());
    if (closed || !host.isConnected) return;
    if (!current()) throw new Error(_('The policy changed. Reopen this editor.'));
    if (!result?.policy || result.error) throw new Error(result?.error || _('Unable to load policy. Reload the page.'));
    const candidate = policyDraft.clone(result.policy); model.check(candidate); closed = true;
    const error = E('p', { class: 'hp-editor-error', role: 'alert' });
    ui.showModal(_('Confirm preset import') + ' · ' + profileNames[profile], [
     E('p', {}, _('This replaces the entire custom draft, including DNS and HTTP clients. You can undo the latest import before saving.')),
     policyTables.details(candidate, labels), error,
     E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: () => { ui.hideModal(); origin?.focus(); } }, _('Cancel')),
      E('button', { type: 'button', class: 'btn cbi-button-action', click: () => {
       try {
        if (!current()) throw new Error(_('The policy changed. Reopen this editor.'));
        model.importPreset(candidate); onCommit(); ui.hideModal(); origin?.focus();
       } catch (failure) { error.textContent = failure.message; }
      } }, _('Replace draft'))])
    ], 'hp-policy-modal');
   } catch (error) { if (!closed) status.textContent = error.message; }
   finally { if (!closed) { load.disabled = false; select.disabled = false; } }
  } }, _('Import preset'));
  content.push(E('hr'), E('label', { for: 'hp-import-profile' }, _('Preset template')),
   E('div', { class: 'hp-policy-toolbar' }, [select, load]), E('p', {}, _('The preview uses the current unsaved proxy and direct DNS addresses.')));
  const undo = E('button', { type: 'button', class: 'btn', disabled: model.hasImportUndo() ? null : '', click: () => {
   if (!model.hasImportUndo()) return;
   closed = true;
   const error = E('p', { class: 'hp-editor-error', role: 'alert' });
   ui.showModal(_('Undo preset import'), [E('p', {}, model.changedSinceImport() ? _('This also discards edits made after the import and restores the draft from before it.') : _('Restore the draft from before the latest preset import?')), error,
    E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: () => { ui.hideModal(); origin?.focus(); } }, _('Cancel')),
     E('button', { type: 'button', class: 'btn cbi-button-action', click: () => {
      try {
       if (!current()) throw new Error(_('The policy changed. Reopen this editor.'));
       model.undoImport(); onCommit(); ui.hideModal(); origin?.focus();
      } catch (failure) { error.textContent = failure.message; }
     } }, _('Confirm'))])], 'hp-policy-modal');
  } }, _('Undo preset import'));
  content.push(undo);
 }
 const host = E('div', { class: 'hp-policy-editor' }, [...content, status]);
 ui.showModal(_('Policy operations'), [host, E('div', { class: 'right' }, E('button', { type: 'button', class: 'btn', click: close }, _('Close')))], 'hp-policy-modal');
}

return baseclass.extend({ descriptors, encode, decode, changes, defaultRow, open, openJSON, openOperations });

