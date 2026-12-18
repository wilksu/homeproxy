/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require baseclass';
'require sfo.policy as policyUI';

const paths = { routing_rule: ['route','rules'], dns_rule: ['dns','rules'], dns_server: ['dns','servers'], ruleset: ['route','rule_set'] };
const clone = value => JSON.parse(JSON.stringify(value));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isSimpleHttpClient = client => !!client && typeof client === 'object' && !Array.isArray(client) && Object.keys(client).every(key => key === 'tag' || key === 'detour');
function downloadOutbound(policy, row) {
 if (!row || row.type !== 'remote') return '';
 if (row.http_client) {
  const client = (policy?.http_clients || []).find(item => item.tag === row.http_client);
  if (!client) return 'client:' + row.http_client;
  return isSimpleHttpClient(client) ? (client.detour || '') : ('client:' + client.tag);
 }
 return row.download_detour || '';
}
function pruneSimpleHttpClient(policy, tag) {
 if (!tag || !Array.isArray(policy.http_clients)) return;
 const index = policy.http_clients.findIndex(client => client.tag === tag);
 if (index < 0 || !isSimpleHttpClient(policy.http_clients[index])) return;
 const used = [...(policy.route?.rule_set || []), ...(policy.dns?.servers || [])].some(entry => entry?.http_client === tag);
 if (used) return;
 policy.http_clients.splice(index, 1);
 if (!policy.http_clients.length) delete policy.http_clients;
}
function applyDownloadOutbound(policy, row, choice, oldClientTag) {
 if (row.type !== 'remote' || !choice) {
  delete row.http_client;
  delete row.download_detour;
 } else if (choice.startsWith('client:')) {
  row.http_client = choice.slice(7);
  delete row.download_detour;
 } else {
  delete row.download_detour;
  policy.http_clients = Array.isArray(policy.http_clients) ? policy.http_clients : [];
  let client = policy.http_clients.find(item => isSimpleHttpClient(item) && item.detour === choice);
  if (!client) {
   const taken = new Set(policy.http_clients.map(item => item.tag));
   const base = 'http-' + choice;
   let tag = base, suffix = 2;
   while (taken.has(tag)) tag = base + '-' + suffix++;
   client = { tag, detour: choice };
   policy.http_clients.push(client);
  }
  row.http_client = client.tag;
 }
 if (oldClientTag && oldClientTag !== row.http_client) pruneSimpleHttpClient(policy, oldClientTag);
}
 const { readResolver, buildResolverPatch } = policyUI;
function get(object, path) { return path.reduce((value, key) => value?.[key], object); }
function write(object, path, value, remove) {
 if (!path.length || path.some(key => ['__proto__','prototype','constructor'].includes(key))) throw new Error(_('Invalid field path.'));
 let parent = object;
 for (const key of path.slice(0, -1)) {
  if (!parent[key] || typeof parent[key] !== 'object') {
   if (remove) return;
   parent[key] = {};
  }
  parent = parent[key];
 }
 if (remove) delete parent[path.at(-1)]; else parent[path.at(-1)] = clone(value);
}
function patch(object, operations) {
 const result = clone(object);
 for (const operation of operations) write(result, operation.path, operation.value, operation.remove);
 return result;
}
function walk(value, visit, path = []) {
 if (!value || typeof value !== 'object') return;
 for (const [key, entry] of Object.entries(value)) {
  const next = [...path, Array.isArray(value) ? +key : key];
  visit(value, key, entry, next); walk(entry, visit, next);
 }
}
function references(policy, kind) {
 const found = [];
 const add = (value, path) => {
  if (typeof value === 'string' && value) found.push({ value, path });
  else if (Array.isArray(value)) value.forEach((entry, i) => { if (typeof entry === 'string') found.push({ value: entry, path: [...path, i] }); });
 };
 const resolver = (value, path) => value && typeof value === 'object' && !Array.isArray(value) ? add(value.server, [...path,'server']) : add(value, path);
 const rules = (entries, prefix, dns) => {
  (entries || []).forEach((rule, i) => {
   const path = [...prefix, i];
   if (kind === 'ruleset') add(rule.rule_set, [...path,'rule_set']);
   if (kind === 'dns_server') {
    if (dns || rule.action === 'resolve') add(rule.server, [...path,'server']);
    resolver(rule.domain_resolver, [...path,'domain_resolver']);
   }
   if (rule.type === 'logical' && Array.isArray(rule.rules)) rules(rule.rules, [...path,'rules'], dns);
  });
 };
 rules(policy.route.rules, ['route','rules'], false); rules(policy.dns.rules, ['dns','rules'], true);
 if (kind === 'dns_server') {
  add(policy.dns.final, ['dns','final']); resolver(policy.route.default_domain_resolver, ['route','default_domain_resolver']);
  for (const [entries, prefix] of [[policy.dns.servers,['dns','servers']],[policy.http_clients,['http_clients']]])
   (entries || []).forEach((entry, i) => resolver(entry.domain_resolver, [...prefix, i, 'domain_resolver']));
 }
 return found;
}
function validate(policy, options = {}) {
 const shape = policyUI.validate('', JSON.stringify(policy));
 if (shape !== true) throw new Error(shape);
 for (const kind of ['dns_server','ruleset']) {
  const rows = get(policy, paths[kind]) || [], tags = new Set();
  for (const row of rows) {
   if (typeof row.tag !== 'string' || !row.tag.trim()) throw new Error(_('A non-empty tag is required.'));
   if (tags.has(row.tag)) throw new Error(_('Duplicate tag') + ': ' + row.tag);
   tags.add(row.tag);
  }
  for (const ref of references(policy, kind)) if (!tags.has(ref.value)) throw new Error(_('Missing reference') + ': ' + ref.value + ' (' + ref.path.join('.') + ')');
 }
 const allowDangling=typeof options.allowDangling==='function'?options.allowDangling():!!options.allowDangling;
 for (const node of allowDangling?[]:options.externalDNS?.() || [])
  if (!(policy.dns.servers || []).some(server => server.tag === node.resolver))
   throw new Error(_('Missing node DNS resolver') + ': ' + node.resolver + ' (' + node.name + ')');
 const clients = new Map();
 for (const client of policy.http_clients || []) {
  if (typeof client.tag !== 'string' || !client.tag.trim() || clients.has(client.tag)) throw new Error(_('Invalid or duplicate HTTP client tag.'));
  clients.set(client.tag,client);
 }
 for (const entry of [...(policy.route.rule_set || []), ...(policy.dns.servers || [])])
  if (entry.http_client && !clients.has(entry.http_client)) throw new Error(_('Missing HTTP client') + ': ' + entry.http_client);
 for (const server of policy.dns.servers || []) {
  if (['udp','tcp','tls','https'].includes(server.type) && (typeof server.server !== 'string' || !server.server.trim())) throw new Error(_('A server address is required.'));
  if (server.server_port != null && (!Number.isInteger(server.server_port) || server.server_port < 1 || server.server_port > 65535)) throw new Error(_('Invalid server port.'));
 }
 for (const set of policy.route.rule_set || []) {
  if (set.type === 'remote') {
   let url; try { url = new URL(set.url); } catch (_) {}
   if (!url || !['http:','https:'].includes(url.protocol)) throw new Error(_('A valid HTTP or HTTPS rule-set URL is required.'));
  }
  if (set.type === 'local' && (typeof set.path !== 'string' || !set.path.trim())) throw new Error(_('A local rule-set path is required.'));
 }
 // Child matchers in logical rules do not carry actions or routing targets.
 for (const [rules, dns] of [[policy.route.rules,false],[policy.dns.rules,true]]) {
  for (const rule of rules || []) {
   const target = dns ? 'server' : 'outbound';
   if ((!rule.action || rule.action === 'route') && !rule[target]) throw new Error(_('Select a target for the routing action.'));
   if (rule.action === 'reject' && rule[target] != null) throw new Error(_('Clear the routing target before selecting reject.'));
  }
 }
 if (options.outbounds) {
  const allowed = new Set(options.outbounds());
  const checkOutbound = value => { if (value != null && (typeof value!=='string' || !value || !allowed.has(value) && !(allowDangling && /^cfg-[a-zA-Z0-9_-]+-out$/.test(value)))) throw new Error(_('Missing outbound') + ': ' + value); };
  checkOutbound(policy.route.final);
  const rules = entries => { for (const rule of entries || []) { checkOutbound(rule.outbound); if (rule.type === 'logical') rules(rule.rules); } };
  rules(policy.route.rules);
  for (const entry of [...(policy.dns.servers || []), ...(policy.http_clients || [])]) checkOutbound(entry.detour);
  for (const set of policy.route.rule_set || []) checkOutbound(set.download_detour);
 }
 // Reject cycles among explicitly named DNS-server resolvers.
 const servers = policy.dns.servers || [], graph = new Map();
 for (const server of servers) {
  const resolver = server.domain_resolver;
  const clientResolver=clients.get(server.http_client)?.domain_resolver;
  graph.set(server.tag, [resolver,clientResolver].map(value=>typeof value==='string'?value:value?.server).filter(Boolean));
 }
 const visiting = new Set(), visited = new Set();
 function check(tag) {
  if (visiting.has(tag)) throw new Error(_('DNS resolver cycle') + ': ' + tag);
  if (visited.has(tag)) return;
  visiting.add(tag); for (const next of graph.get(tag) || []) check(next);
  visiting.delete(tag); visited.add(tag);
 }
 for (const tag of graph.keys()) check(tag);
 return true;
}
function rename(policy, kind, oldTag, newTag, options, ignore) {
 if (!oldTag || oldTag === newTag) return;
 const refs = references(policy, kind).filter(ref => ref.value === oldTag);
 const known = new Set(refs.map(ref => JSON.stringify(ref.path)));
 const opaque = [];
 walk(policy, (_parent, key, value, path) => {
  if (ignore && ignore.every((part, i) => path[i] === part)) return;
  if (key !== 'tag' && value === oldTag && !known.has(JSON.stringify(path))) opaque.push(path.join('.'));
 });
 if (kind === 'dns_server') for (const node of options.externalDNS?.() || [])
  if (node.resolver === oldTag) opaque.push(_('Node') + ' ' + node.name);
 if (opaque.length) throw new Error(_('Cannot safely change a tag used by advanced fields or nodes') + ': ' + opaque.join(', '));
 for (const ref of refs) write(policy, ref.path, newTag, false);
}
function create(source, options = {}) {
 const shape = policyUI.validate('', source);
 if (shape !== true) throw new Error(shape);
 let savedSource = source, saved = JSON.parse(source), value = clone(saved), revision = 0, importUndo;
 const accept = candidate => {
  validate(candidate, options);
  if (!equal(value, candidate)) { value = candidate; revision++; }
 };
 const commit = operation => { const next = clone(value); operation(next); accept(next); };
 const list = (policy, kind) => {
  if (!paths[kind]) throw new Error(_('Unknown policy table.'));
  if (!get(policy, paths[kind])) write(policy, paths[kind], [], false);
  return get(policy, paths[kind]);
 };
 const setRow = (policy, kind, index, entry) => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(_('Expected an object.'));
  const rows = list(policy, kind);
  if (index == null) { rows.push(clone(entry)); return; }
  const old = rows[index];
  if (!old) throw new Error(_('The row no longer exists.'));
  rows[index] = clone(entry);
  if (kind === 'dns_server' || kind === 'ruleset') rename(policy, kind, old.tag, entry.tag, options);
 };
 return {
  check: candidate => validate(candidate, options),
  checkRow(kind, index, entry) { const next = clone(value); setRow(next, kind, index, entry); return validate(next, options); },
  replace(candidate) { accept(clone(candidate)); },
  replaceRow(kind, index, entry) { commit(policy => { setRow(policy, kind, index, entry); }); },
  importPreset(candidate) {
   const before = clone(value), previousRevision = revision;
   this.replace(candidate);
   if (revision !== previousRevision) importUndo = { before, revision };
  },
  hasImportUndo: () => !!importUndo,
  changedSinceImport: () => !!importUndo && importUndo.revision !== revision,
  undoImport() {
   if (!importUndo) throw new Error(_('There is no preset import to undo.'));
   this.replace(importUndo.before); importUndo = null;
  },
  read: () => clone(value), revision: () => revision,
  dirty: () => !equal(value, saved), serialize: () => equal(value, saved) ? savedSource : JSON.stringify(value),
  validate: () => validate(value, options),
  markSaved() { savedSource = this.serialize(); saved = clone(value); importUndo = null; },
  reset() { value = clone(saved); revision++; importUndo = null; },
  row(kind, index) { const row = get(value, paths[kind])?.[index]; if (!row) throw new Error(_('The row no longer exists.')); return clone(row); },
  add(kind, entry, extra) {
   commit(policy => {
    const rows = list(policy, kind);
    rows.push(clone(entry));
    if (kind === 'ruleset' && ((extra && Object.hasOwn(extra, 'downloadOutbound')) || rows.at(-1).type !== 'remote'))
     applyDownloadOutbound(policy, rows.at(-1), extra?.downloadOutbound ?? '', null);
   });
  },
  edit(kind, index, operations, extra) {
   commit(policy => {
    const rows = list(policy, kind), old = rows[index];
    if (!old) throw new Error(_('The row no longer exists.'));
    const oldClientTag = old.http_client;
    setRow(policy, kind, index, patch(old, operations));
    if (kind === 'ruleset' && ((extra && Object.hasOwn(extra, 'downloadOutbound')) || rows[index].type !== 'remote')) {
     const nextChoice = extra && Object.hasOwn(extra, 'downloadOutbound') ? extra.downloadOutbound : downloadOutbound(policy, rows[index]);
     applyDownloadOutbound(policy, rows[index], nextChoice, oldClientTag);
    }
   });
  },
  remove(kind, index) {
   commit(policy => {
    const rows = list(policy, kind), row = rows[index];
    if (!row) throw new Error(_('The row no longer exists.'));
    const oldClientTag = kind === 'ruleset' ? row.http_client : null;
    if (kind === 'dns_server' || kind === 'ruleset') {
     const refs = references(policy, kind).filter(ref => ref.value === row.tag && !(ref.path[0] === paths[kind][0] && ref.path[1] === paths[kind][1] && ref.path[2] === index));
     if (refs.length) throw new Error(_('Cannot delete an item that is still referenced') + ': ' + refs.map(ref => ref.path.join('.')).join(', '));
     // Reuse the conservative opaque-reference guard without committing a rename.
     rename(policy, kind, row.tag, row.tag + '-deleted', options, [...paths[kind], index]);
    }
    rows.splice(index, 1);
    if (oldClientTag) pruneSimpleHttpClient(policy, oldClientTag);
   });
  },
  move(kind, index, direction) {
   commit(policy => { const rows = get(policy, paths[kind]) || [], destination = index + direction;
    if (![-1,1].includes(direction) || index < 0 || index >= rows.length || destination < 0 || destination >= rows.length) return;
    const [row] = rows.splice(index, 1); rows.splice(destination, 0, row);
   });
  },
  settings(operations) { commit(policy => { for (const operation of operations) write(policy, operation.path, operation.value, operation.remove); }); }
 };
}
return baseclass.extend({ clone, get, patch, references, validate, isSimpleHttpClient, downloadOutbound, readResolver, buildResolverPatch, create });
