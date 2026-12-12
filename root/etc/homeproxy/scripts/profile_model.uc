/* SPDX-License-Identifier: GPL-2.0-only */
/* Global core environment; profiles own policy content and protocol sniffing. */
import { policyFor, profiles as templates, outboundReferences } from 'policy';
import { nodeModel } from 'node_model';

export const coreDefaults = {
 proxy_mode: 'redirect_tproxy', ipv6_support: '1', bind_interface: '', log_level: 'warn',
 tcpip_stack: 'system', udp_mapping: 'endpoint_independent', udp_filtering: 'endpoint_independent', udp_timeout: '300', udp_nat_max: '0'
};
export const accessKeys = ['listen_interfaces','proxy_self','lan_proxy_mode','lan_proxy_ipv4_ips','lan_proxy_ipv6_ips','lan_proxy_mac_addrs','lan_direct_ipv4_ips','lan_direct_ipv6_ips','lan_direct_mac_addrs','bypass_ipv4','bypass_ipv6','bypass_cn_traffic'];
function parse(value, fallback) { if (!value) return fallback; try { return json(value); } catch(e) { die('Invalid profile JSON: ' + e); } }
function object(value) { return type(value) === 'object'; }
export function canonical(value) {
 if (type(value) === 'array') return map(value, canonical);
 if (!object(value)) return value;
 const result = {}; for (let key in sort(keys(value))) result[key] = canonical(value[key]); return result;
};
export function same(a,b) { return sprintf('%J',canonical(a)) === sprintf('%J',canonical(b)); };
export function readProfile(uci,id) {
 const record = uci.get_all('homeproxy',id);
 if (record?.['.type'] !== 'policy_profile') die('Profile is missing: ' + id);
 return { id, label: record.label || id, template:record.template || 'custom', main_node:record.main_node || 'nil',
  dns_server:record.dns_server || 'https://1.1.1.1/dns-query',china_dns_server:record.china_dns_server || '223.5.5.5',
  sniff:record.sniff ?? '1', native:record.native || null };
};
export function activeProfile(uci) {
 const id = uci.get('homeproxy','config','active_policy');
 if(!id)die('Active profile is not configured');
 return readProfile(uci,id);
};
export function nativeFor(uci,record) { return policyFor(uci,record.template,null,record).policy; };
export function catalog(uci) {
 const list=[];uci.foreach('homeproxy','policy_profile',r=>push(list,readProfile(uci,r['.name'])));
 return {profiles:list,active:activeProfile(uci).id};
};
export function accessConfig(uci) {
 const result={};for(let key in accessKeys){const v=uci.get('homeproxy','control',key);if(v !== null)result[key]=v;}
 return result;
};
export function validateCore(core) {
 if(!object(core))die('Core settings must be an object');
 for(let key in keys(core))if(!(key in keys(coreDefaults)))die('Unknown core setting: '+key);
 const c={...coreDefaults,...core};
 const enums={proxy_mode:['redirect','redirect_tproxy','redirect_tun','tun'],ipv6_support:['0','1'],log_level:['trace','debug','info','warn','error','fatal'],tcpip_stack:['system','mixed','gvisor'],udp_mapping:['endpoint_independent','address_dependent','address_and_port_dependent'],udp_filtering:['endpoint_independent','address_dependent','address_and_port_dependent']};
 for(let key in keys(c))if(type(c[key]) !== 'string')die('Core setting must be text: '+key);
 for(let key in keys(enums))if(!(c[key] in enums[key]))die('Invalid core setting: '+key);
 for(let key in ['udp_timeout','udp_nat_max'])if(!match(c[key],/^[0-9]+$/) || length(c[key])>10 || +c[key]>4294967295)die('Invalid UDP setting: '+key);
 if(c.bind_interface && !match(c.bind_interface,/^[a-zA-Z0-9_.:@-]{1,64}$/))die('Invalid egress interface');
 return c;
};
export function coreConfig(uci) {
 const result={};for(let key in keys(coreDefaults))result[key]=uci.get('homeproxy','config',key) ?? coreDefaults[key];
 return validateCore(result);
};
export function validateProfileNodes(uci,p,policy) {
 policy ??= nativeFor(uci,p);
 const model=nodeModel(uci),dnsTags={};for(let server in policy.dns.servers || [])dnsTags[server.tag]=true;
 if(p.main_node && p.main_node!=='nil')model.validate(p.main_node);
 for(let tag in outboundReferences(policy)) {
  if(tag==='direct-out')continue;
  const id=tag==='main-out'?p.main_node:match(tag,/^cfg-(.+)-out$/)?.[1];
  if(!id || id==='nil')die('Select a valid proxy node for '+tag);
  model.validate(id);
 }
 for(let entry in model.entries()) {
  const resolver=entry.node.node_domain_resolver || (entry.node.node_domain_strategy?'default-dns':null);
  if(resolver && !dnsTags[resolver])die('Node DNS resolver is missing from native policy: '+resolver+' ('+entry.id+')');
 }
 return model;
};
export function validateProfile(uci,input,strict) {
 strict ??= true;
 if(!object(input) || !match(input.id || '',/^(preset_[a-z_]+|profile_[a-zA-Z0-9_]{1,64})$/))die('Invalid profile ID');
 if(type(input.label) !== 'string' || !length(trim(input.label)) || length(input.label)>160)die('A profile name is required');
 if(!(input.template in templates))die('Unknown profile template');
 const existing=uci.get_all('homeproxy',input.id);
 if(existing && existing['.type'] !== 'policy_profile')die('Profile ID already belongs to another section');
 for(let key in keys(input))if(!(key in ['id','label','template','main_node','dns_server','china_dns_server','sniff','native']))die('Unknown profile setting: '+key);
 if(existing && (existing.template || 'custom') !== input.template)die('Profile template cannot be changed');
 if(input.template !== 'custom') {
  if(input.id !== 'preset_'+input.template || !existing || input.label !== existing.label || input.native !== null)die('Built-in rule structure cannot be changed');
 } else if(index(input.id,'preset_') === 0)die('Built-in rules are read only');
 const p={id:input.id,label:trim(input.label),template:input.template,sniff:input.sniff,main_node:input.main_node || 'nil',dns_server:input.dns_server || 'https://1.1.1.1/dns-query',china_dns_server:input.china_dns_server || '223.5.5.5',native:input.template === 'custom' ? input.native : null};
 if(type(p.sniff)!=='string' || !(p.sniff in ['0','1']))die('Invalid protocol sniffing flag');
 if(type(p.main_node)!=='string' || type(p.native)!=='string' && p.template === 'custom')die('Invalid profile content');
 const policy=nativeFor(uci,p),dnsTags={},setTags={},httpTags={};
 function tagList(entries,tags){if(type(entries)!=='array' && entries !== null)die('Expected an array');for(let e in entries || []){if(!object(e)||type(e.tag)!=='string'||!length(e.tag)||tags[e.tag])die('Missing or duplicate tag');tags[e.tag]=true;}}
 tagList(policy.dns.servers,dnsTags);tagList(policy.route.rule_set,setTags);tagList(policy.http_clients,httpTags);
 function reference(value,tags,label){for(let tag in type(value)==='array'?value:[value])if(tag !== null && (type(tag)!=='string'||!tags[tag]))die('Missing '+label+': '+tag);}
 function resolver(value){if(value !== null)reference(object(value)?value.server:value,dnsTags,'DNS resolver');}
 function rules(entries,dns,depth){if(depth>64)die('Logical rules nested too deeply');for(let rule in entries || []){if(!object(rule))die('Each rule must be an object');if(rule.type==='logical'){if(!(rule.mode in ['and','or'])||type(rule.rules)!=='array')die('Invalid logical rule');rules(rule.rules,dns,depth+1);}reference(rule.rule_set,setTags,'rule set');if(dns)reference(rule.server,dnsTags,'DNS server');else if(rule.action==='resolve')reference(rule.server,dnsTags,'DNS server');resolver(rule.domain_resolver);}}
 rules(policy.route.rules,false,0);rules(policy.dns.rules,true,0);reference(policy.dns.final,dnsTags,'DNS server');resolver(policy.route.default_domain_resolver);
 for(let server in policy.dns.servers || []){resolver(server.domain_resolver);reference(server.http_client,httpTags,'HTTP client');}
 for(let client in policy.http_clients || [])resolver(client.domain_resolver);
 for(let set in policy.route.rule_set || [])reference(set.http_client,httpTags,'HTTP client');
 // External IDs retain their spelling in inactive drafts; internal tags remain strict.
 for(let tag in outboundReferences(policy))if(tag!=='direct-out' && tag!=='main-out' && !match(tag,/^cfg-[a-zA-Z0-9_-]+-out$/))die('Invalid outbound tag: '+tag);
 if(strict)validateProfileNodes(uci,p,policy);
 const resolving={},resolved={},servers={},clients={};for(let server in policy.dns.servers || [])servers[server.tag]=server;for(let client in policy.http_clients || [])clients[client.tag]=client;
 function cycle(tag){if(resolving[tag])die('DNS resolver cycle: '+tag);if(resolved[tag])return;resolving[tag]=true;const server=servers[tag];for(let resolver in [server?.domain_resolver,clients[server?.http_client]?.domain_resolver]){const next=object(resolver)?resolver.server:resolver;if(next)cycle(next);}delete resolving[tag];resolved[tag]=true;}
 for(let tag in keys(dnsTags))cycle(tag);
 return p;
};
export function writeProfile(uci,p) {
 if(p.template!=='custom') {
  const existing=readProfile(uci,p.id);
  if(p.id!=='preset_'+p.template || p.template!==existing.template || p.label!==existing.label || p.native !== null)die('Built-in rule structure cannot be changed');
 } else if(index(p.id,'preset_')===0)die('Built-in rule structure cannot be changed');
 uci.set('homeproxy',p.id,'policy_profile');
 for(let key in ['label','template','main_node','dns_server','china_dns_server','sniff'])uci.set('homeproxy',p.id,key,p[key]);
 if(p.template==='custom')uci.set('homeproxy',p.id,'native',p.native);else uci.delete('homeproxy',p.id,'native');
};
export function effectiveProfile(p) { return {template:p.template,main_node:p.main_node,dns_server:p.dns_server,china_dns_server:p.china_dns_server,sniff:p.sniff,native:p.template==='custom'?parse(p.native,null):null}; };

// Compare the firewall's active address sets, independent of server tags/order.
export function fakeIPRanges(uci,p) {
 const ranges={};for(let server in nativeFor(uci,p).dns.servers || [])if(server.type==='fakeip')
  for(let key in ['inet4_range','inet6_range'])if(server[key])ranges[server[key]]=true;
 return sort(keys(ranges));
};
export function profileApply(uci,before,after) {
 if(!same(fakeIPRanges(uci,before),fakeIPRanges(uci,after)))return 'core_and_firewall';
 return same(effectiveProfile(before),effectiveProfile(after))?'none':'core';
};
export function coreApply(before,after) {
 if(before.proxy_mode!==after.proxy_mode || before.ipv6_support!==after.ipv6_support)return 'core_and_firewall';
 return same(before,after)?'none':'core';
};
