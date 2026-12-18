/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require baseclass';

function validate(_section, value) {
 try {
  if (typeof value !== 'string' || !value.trim()) throw new Error(_('Enter the native policy JSON.'));
  const policy = JSON.parse(value);
  if (!policy || Array.isArray(policy) || typeof policy !== 'object') throw new Error(_('Expected an object.'));
  for (const key of Object.keys(policy))
   if (!['route', 'dns', 'http_clients'].includes(key)) throw new Error(_('Only route, dns and http_clients belong to a policy.'));
  for (const key of ['route', 'dns']) {
   if (!policy[key] || Array.isArray(policy[key]) || typeof policy[key] !== 'object' || typeof policy[key].final !== 'string' || !policy[key].final.trim())
    throw new Error(_('Both route and dns require an object and an explicit final target.'));
  }
  for (const [section, key] of [['route', 'rules'], ['route', 'rule_set'], ['dns', 'servers'], ['dns', 'rules']])
   if (policy[section][key] != null && !Array.isArray(policy[section][key])) throw new Error(section + '.' + key + ': ' + _('Expected an array.'));
  if (policy.http_clients != null && !Array.isArray(policy.http_clients)) throw new Error('http_clients: ' + _('Expected an array.'));
  for (const list of [policy.route.rule_set, policy.dns.servers, policy.http_clients]) for (const item of list || [])
   if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(_('Array entries must be objects.'));
  const rules = (entries, depth = 0) => {
   if (depth > 64) throw new Error(_('Logical rules are nested too deeply.'));
   for (const rule of entries || []) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error(_('Each rule must be an object.'));
    if (rule.type === 'logical') {
     if (!['and', 'or'].includes(rule.mode) || !Array.isArray(rule.rules))
      throw new Error(_('Logical rules require and/or mode and a rules array.'));
     rules(rule.rules, depth + 1);
    }
   }
  };
  rules(policy.route.rules); rules(policy.dns.rules);
  return true;
 } catch (error) { return error.message; }
}

const conditionLabels = {
 rule_set: _('Rule set'), domain: _('Domain'), domain_suffix: _('Domain suffix'), domain_keyword: _('Domain keyword'),
 domain_regex: _('Domain regular expression'), ip_cidr: _('Destination IP / CIDR'), source_ip_cidr: _('Source IP / CIDR'),
 ip_is_private: _('Private destination IP'), source_ip_is_private: _('Private source IP'),
 network: _('Transport protocol'), protocol: _('Application protocol'), port: _('Destination port'), port_range: _('Destination port range'),
 source_port: _('Source port'), source_port_range: _('Source port range'), inbound: _('Inbound tag'), query_type: _('DNS query type'),
 strategy: _('DNS strategy')
};
function describeMatch(condition, depth = 0) {
 if (depth > 12 || !condition || typeof condition !== 'object' || Array.isArray(condition)) return _('Native condition (see JSON)');
 const parts = [], unknown = [];
 if (condition.type === 'logical' && Array.isArray(condition.rules) && ['and', 'or'].includes(condition.mode)) {
  parts.push((condition.mode === 'and' ? _('All of') : _('Any of')) + ': (' + condition.rules.map(rule => describeMatch(rule, depth + 1)).join(' ; ') + ')');
 } else if (condition.type != null || condition.rules != null || condition.mode != null) unknown.push('logical');
 for (const [key, value] of Object.entries(condition)) {
  if (['type', 'rules', 'mode', 'invert'].includes(key)) continue;
  if (Object.hasOwn(conditionLabels, key)) {
   const values = Array.isArray(value) ? value : [value];
   if (values.every(v => ['string','number','boolean'].includes(typeof v)))
    parts.push(conditionLabels[key] + ': ' + values.map(v => v === true ? _('Yes') : v === false ? _('No') : String(v)).join(' / '));
   else unknown.push(key);
  } else unknown.push(key);
 }
 if (unknown.length) parts.push(_('Other native conditions (see JSON)') + ': ' + unknown.join(', '));
 // Only explicit logical rules state AND/OR; field count alone cannot infer it.
 let summary = parts.join(' ; ') || _('All traffic');
 if (condition.invert === true) summary = _('Does not match') + ': (' + summary + ')';
 return summary;
}
// Invalidate as soon as input changes, including the debounce interval.
function latestPreview(fetchPolicy, accept, reject) {
 let revision = 0;
 return {
  invalidate() { revision++; },
  async load(...args) {
   const current = ++revision;
   try {
    const result = await fetchPolicy(...args);
    if (!result || result.error || !result.policy) throw new Error(result?.error || _('Unable to load policy. Reload the page.'));
    if (current === revision) accept(result.policy);
    return current === revision ? result.policy : null;
   } catch (error) { if (current === revision) reject(error); return null; }
  }
 };
}

function readResolver(value) {
 if (typeof value === 'string') return { server: value, strategy: '' };
 if (value && typeof value === 'object' && !Array.isArray(value)) return { server: value.server || '', strategy: value.strategy || '' };
 return { server: '', strategy: '' };
}
function buildResolverPatch(path, current, server, strategy) {
 const cleanServer = (server || '').trim(), cleanStrategy = cleanServer ? (strategy || '').trim() : '';
 if (!cleanServer) return current === undefined ? [] : [{ path, remove: true }];
 const extra = current && typeof current === 'object' && !Array.isArray(current)
  ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== 'server' && key !== 'strategy'))
  : {};
 const hasExtra = Object.keys(extra).length > 0;
 const next = cleanStrategy ? { ...extra, server: cleanServer, strategy: cleanStrategy } : hasExtra ? { ...extra, server: cleanServer } : cleanServer;
 return JSON.stringify(current) === JSON.stringify(next) ? [] : [{ path, value: next }];
}
return baseclass.extend({ validate, describeMatch, latestPreview, readResolver, buildResolverPatch });
