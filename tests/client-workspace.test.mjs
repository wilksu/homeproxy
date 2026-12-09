import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHomeproxy } from './support/luci-form.mjs';
import { loadClientView, renderClientForm, uciFixture } from './support/client-view.mjs';

async function workspace({ hosts = {}, service } = {}) {
 const uci = uciFixture([{ '.name': 'config', '.type': 'homeproxy' }]);
 const { hp } = loadHomeproxy({ uci });
 const view = loadClientView({ hp, uci, service, features: { version: '1.14.0', hp_has_tproxy: true, hp_has_tun: true, hp_has_ip_full: true, with_gvisor: true } });
 const map = await renderClientForm(view, 'homeproxy', hosts, {}, { homeproxy: { instances: { 'sing-box-c': { running: true } } } });
 return { map, view };
}

test('one workspace keeps field storage separate from visible tabs and dependency IDs', async () => {
 const { map } = await workspace();
 assert.equal(map.children.length, 1);
 assert.deepEqual(map.children[0].tab_names, ['basic', 'routing_rule', 'dns', 'dns_server', 'dns_rule', 'ruleset', 'control']);
 for (const [key, section, tab] of [
  ['enabled','config','basic'],
  ['proxy_mode','config','basic'], ['listen_interfaces','control','interface'], ['lan_proxy_ipv4_ips','control','sources'],
  ['sniff','config',undefined], ['udp_timeout','routing',undefined], ['tcpip_stack','routing',undefined]
 ]) {
  const field = map.find(key);
  assert.equal(field.ucisection, section, key);
  assert.equal(field.tabName, tab, key);
  assert.equal(field.retain, true, key);
 }
 const access = map.find('_control').subsection;
 assert.equal(access.section, 'control');
 assert.deepEqual(access.tab_names, ['interface', 'sources', 'destinations']);
 const basic = map.children[0].children.filter(field => field.tabName === 'basic').map(field => field.option);
 assert.deepEqual(basic, ['enabled', 'routing_mode', 'main_node', 'dns_server', 'china_dns_server', 'proxy_mode', 'ipv6_support', '_custom_hint', '_connection']);
 for (const prefix of ['lan_proxy', 'lan_direct']) {
  const expectedMode = prefix === 'lan_proxy' ? 'listed_only' : 'except_listed';
  assert.deepEqual(map.find(prefix + '_ipv6_ips').deps, [{ 'homeproxy.control.lan_proxy_mode': expectedMode, 'homeproxy.config.ipv6_support': '1' }]);
 }
 assert.deepEqual(map.find('bypass_ipv6').deps, [{ 'homeproxy.config.ipv6_support': '1' }]);
 assert.equal(map.find('native'), null, 'the main page must not contain the old full JSON editor');
 assert.equal(map.find('_connection').subsection.section, 'routing');
 assert.deepEqual(map.find('lan_proxy_ipv4_ips').deps, [{ 'homeproxy.control.lan_proxy_mode': 'listed_only' }]);
 assert.deepEqual(map.find('_heading_transport').deps, map.find('udp_timeout').deps);
 assert.ok(map.find('udp_timeout').deps.every(dep => Object.hasOwn(dep, 'homeproxy.config.proxy_mode')));
});

test('host hints provide names for both address families and MACs without restricting CIDR entry', async () => {
 const { map } = await workspace({ hosts: { 'AA:BB:CC:DD:EE:FF': { name: 'Laptop', ipaddrs: ['192.168.1.7'], ip6addrs: ['fd00::7'] } } });
 for (const prefix of ['lan_proxy','lan_direct']) {
  for (const [suffix, value] of [['ipv4_ips','192.168.1.7'], ['ipv6_ips','fd00::7'], ['mac_addrs','AA:BB:CC:DD:EE:FF']]) {
   const field = map.find(prefix + '_' + suffix);
   assert.match(field.vallist[field.keylist.indexOf(value)], /Laptop/);
  }
 }
 assert.equal(map.find('lan_proxy_ipv4_ips').datatype, 'or(ip4addr,cidr4)');
 assert.equal(map.find('lan_proxy_ipv6_ips').datatype, 'or(ip6addr,cidr6)');
 assert.ok(map.find('dns_server').keylist.includes('https://dns.alidns.com/dns-query'));
 assert.ok(map.find('china_dns_server').keylist.includes('223.5.5.5'));
 assert.notEqual(map.find('udp_mapping').vallist[0], 'endpoint_independent');
});

test('status follows the client instance and treats an RPC failure as unknown', async () => {
 let response = { homeproxy: { instances: { 'sing-box-s': { running: true } } } };
 const { map, view } = await workspace({ service: () => response instanceof Error ? Promise.reject(response) : Promise.resolve(response) });
 const status = map.rendered.all().find(node => node.attributes.id === 'service_status');
 assert.equal(status.attributes['data-state'], 'running');
 assert.equal(view.pollCallbacks.length, 1);
 assert.equal(view.pollCallbacks[0].interval, 5);
 await view.pollCallbacks[0].callback();
 assert.equal(status.dataset.state, 'stopped', 'a running server must not imply a running client');
 response = new Error('RPC unavailable');
 await view.pollCallbacks[0].callback();
 assert.equal(status.dataset.state, 'unknown');
});


test('saving presentation fields does not rebuild preview or toolbar references', async () => {
 const { map } = await workspace();
 for (const name of ['_policy_routing_rule', '_policy_dns', '_policy_dns_server', '_policy_dns_rule', '_policy_ruleset', '_heading_transport']) {
  const field = map.find(name);
  field.cfgvalue = () => { throw new Error('Presentation was rebuilt during save: ' + name); };
  await field.parse('config');
 }
});
