import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPolicyTables } from './support/policy-ui.mjs';
const tables = loadPolicyTables();
const tabs = ['routing_rule', 'dns', 'dns_server', 'dns_rule', 'ruleset'];
const baseline = { route: { rules: [], rule_set: [], final: 'direct-out', default_domain_resolver: 'dns-a' }, dns: { servers: [], rules: [], final: 'dns-a', reverse_mapping: false } };
const allText = node => [node.text || '', ...node.children.flatMap(child => allText(child))].join(' ');

test('empty policy tables have explicit empty rows and separate fallback targets', () => {
 for (const tab of ['routing_rule', 'dns_server', 'dns_rule', 'ruleset']) {
  const view = tables.render(tab, baseline, {}, () => {});
  const empty = view.all().find(node => node.attributes.class === 'td sfo-empty-state');
  assert.ok(empty, tab); assert.ok(Number(empty.attributes.colspan) > 1);
  assert.match(allText(empty), /No .* yet\./);
 }
 assert.equal(tables.project('routing_rule', baseline).fallback.value, 'Direct · direct-out');
 assert.equal(tables.project('dns_rule', baseline).fallback.value, 'dns-a');
 const settings = tables.project('dns', baseline);
 assert.ok(settings.rows.some(row => row.cells[1] === 'No'), 'false must remain distinguishable from absence');
 assert.ok(settings.rows.some(row => row.cells[0] === 'Node domain resolver'));
});
test('view actions retain complete native objects and never offer mutable controls', () => {
 const policy = structuredClone(baseline);
 policy.route.rules = [{ type: 'logical', mode: 'or', rules: [{ domain_suffix: ['a.test'], unknown: 0 }], action: 'reject', future_native: false }];
 policy.route.rule_set = [{ type: 'remote', tag: 'set-a', format: 'binary', url: 'https://example.test/r.srs', http_client: 'download' }];
 policy.http_clients = [{ tag: 'download', detour: 'main-out', future_options: { a: 1 } }];
 const before = JSON.stringify(policy), viewed = [];
 for (const tab of tabs) {
  const view = tables.render(tab, policy, {}, (...args) => viewed.push(args));
  assert.ok(!view.all().some(node => ['input','select','textarea'].includes(node.tag)));
  for (const button of view.all().filter(node => node.tag === 'button')) {
   assert.equal(allText(button).trim(), 'View');
   button.attributes.click({currentTarget: button});
  }
 }
 assert.equal(viewed[0][1], policy.route.rules[0]);
 assert.deepEqual(tables.project('ruleset', policy).rows[0].native, policy.route.rule_set[0], 'no synthetic fields leak into native details');
 assert.equal(tables.project('ruleset', policy).rows[0].cells[3], 'Selected proxy · main-out · download');
 tables.details(policy);
 assert.equal(JSON.stringify(policy), before, 'projection and dialogs must not mutate native data');
 const copy = structuredClone(policy);
 copy.route.rule_set.push({ type: 'remote', tag: 'set-b', format: 'binary', url: 'https://example.test/b.srs' });
 copy.route.rule_set.push({ type: 'local', tag: 'set-c', format: 'binary', path: '/etc/sfo/c.srs' });
 const projected = tables.project('ruleset', copy);
 assert.equal(projected.rows[1].cells[3], 'Default');
 assert.equal(projected.rows[2].cells[3], '—');
});
test('DNS Settings tab renders inline LuCI controls and rule tables expose inline fallback selectors', () => {
 const policy = {
  route: { rules: [], rule_set: [], final: 'direct-out', default_domain_resolver: 'dns-a' },
  dns: {
   servers: [{ type: 'udp', tag: 'dns-a', server: '223.5.5.5' }, { type: 'tls', tag: 'dns-b', server: '1.1.1.1' }],
   rules: [], final: 'dns-a', reverse_mapping: true, optimistic: { enabled: false, timeout: '12h' }
  }
 };
 const patches = [], errors = new Map();
 const actions = {
  setFieldError: (k, msg) => msg ? errors.set(k, msg) : errors.delete(k),
  patchSettings: (ops, opts) => { patches.push({ ops, opts }); return true; }
 };
 const dnsView = tables.render('dns', policy, {}, () => {}, actions);
 assert.equal(dnsView.all().some(node => node.tag === 'table'), false, 'DNS Settings must not render as a table');
 const controlByLabel = label => dnsView.all().find(node => node.attributes['aria-label'] === label);

 const strategy = controlByLabel('DNS strategy');
 strategy.value = 'ipv4_only'; strategy.attributes.change();
 assert.deepEqual(patches.at(-1).ops, [{ path: ['dns', 'strategy'], value: 'ipv4_only' }]);

 const nodeStrategy = controlByLabel('Node domain strategy');
 assert.equal(nodeStrategy.attributes.disabled, undefined);
 nodeStrategy.value = 'ipv4_only'; nodeStrategy.attributes.change();
 assert.deepEqual(patches.at(-1).ops, [{ path: ['route', 'default_domain_resolver'], value: { server: 'dns-a', strategy: 'ipv4_only' } }]);

 const optimistic = controlByLabel('Optimistic DNS cache');
 optimistic.checked = true; optimistic.attributes.change();
 assert.deepEqual(patches.at(-1).ops, [{ path: ['dns', 'optimistic'], value: { enabled: true, timeout: '12h' } }]);

 const timeout = controlByLabel('DNS timeout');
 timeout.value = '5'; timeout.attributes.input();
 assert.match(errors.get('timeout') || '', /duration with unit/);
 timeout.value = '5s'; timeout.attributes.input();
 assert.equal(errors.has('timeout'), false);
 assert.deepEqual(patches.at(-1), { ops: [{ path: ['dns', 'timeout'], value: '5s' }], opts: { rerender: false } });

 const routeView = tables.render('routing_rule', policy, { n1: 'Proxy 1' }, () => {}, actions);
 const routeFallback = routeView.all().find(node => node.attributes['aria-label'] === 'Default outbound');
 assert.equal(routeFallback.tag, 'select');
 routeFallback.value = 'cfg-n1-out'; routeFallback.attributes.change();
 assert.deepEqual(patches.at(-1).ops, [{ path: ['route', 'final'], value: 'cfg-n1-out' }]);

 const dnsRuleView = tables.render('dns_rule', policy, {}, () => {}, actions);
 const dnsFallback = dnsRuleView.all().find(node => node.attributes['aria-label'] === 'Default DNS server');
 assert.equal(dnsFallback.tag, 'select');
 dnsFallback.value = 'dns-b'; dnsFallback.attributes.change();
 assert.deepEqual(patches.at(-1).ops, [{ path: ['dns', 'final'], value: 'dns-b' }]);
});
