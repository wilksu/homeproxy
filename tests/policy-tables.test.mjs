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
 tables.details(policy);
 assert.equal(JSON.stringify(policy), before, 'projection and dialogs must not mutate native data');
});
