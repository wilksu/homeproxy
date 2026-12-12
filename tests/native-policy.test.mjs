import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHomeproxy } from './support/luci-form.mjs';
import { loadClientView, renderClientForm, uciFixture } from './support/client-view.mjs';
import { loadPolicyUI } from './support/policy-ui.mjs';
import { loadNodeHelpers } from './support/node-view.mjs';

async function fields() {
 const uci = uciFixture([{ '.name': 'config', '.type': 'homeproxy',active_policy:'profile_custom' },{'.name':'profile_custom','.type':'policy_profile',template:'custom'}]);
 const { hp } = loadHomeproxy({ uci });
 return renderClientForm(loadClientView({ hp, uci, features: {} }), 'homeproxy');
}
test('policy pages stay resident and the native schema validator preserves custom content', async () => {
 const map = await fields();
 for (const tab of ['routing_rule', 'dns', 'dns_server', 'dns_rule', 'ruleset']) {
  const field = map.find('_policy_' + tab);
  assert.equal(field.tabName, tab);
  assert.equal(field.deps, undefined, 'preset and custom share the same tab');
  assert.equal(field.cfgvalue().attributes.class, 'hp-policy-panel-body');
 }
 assert.equal(map.find('native'), null);
 const validate = loadPolicyUI().validate;
 assert.equal(map.find('main_node').retain, true);
 const policy = { route: { final: 'main-out', rules: [{ type: 'logical', mode: 'and', rules: [] }] }, dns: { final: 'dns', servers: [{ type: 'local', tag: 'dns' }] } };
 assert.equal(validate('policy', JSON.stringify(policy)), true);
 for (const bad of ['null', '[]', '{', JSON.stringify({ ...policy, inbounds: [] }), JSON.stringify({ route: {}, dns: {} })])
  assert.equal(typeof validate('policy', bad), 'string');
});
test('native references are protected across nested routes, DNS and download clients', () => {
 const { nodeReferences } = loadNodeHelpers();
 const native = { route: { rules: [{ type: 'logical', rules: [{ outbound: 'cfg-used-out' }] }] }, dns: { servers: [{ detour: 'cfg-used-out' }] }, http_clients: [{ detour: 'cfg-used-out' }] };
 const record = { '.name': 'profile_custom', '.type': 'policy_profile', native: JSON.stringify(native) };
 assert.deepEqual(nodeReferences([{'.name':'config',active_policy:'profile_custom'},record], ['used']), ['profile_custom · native']);
 assert.deepEqual(nodeReferences([{'.name':'config',active_policy:'profile_custom'},record], ['unused']), []);
 assert.ok(nodeReferences([{'.name':'config',active_policy:'profile_custom'},{ ...record, native: '{' }], ['unused']).length);
});

test('inactive profile references are advisory while active profiles and surviving node dependencies block deletion',()=>{
 const {nodeReferences}=loadNodeHelpers();
 const records=[{'.name':'config',active_policy:'profile_active'},{'.name':'profile_active','.type':'policy_profile',main_node:'live'},{'.name':'profile_inactive','.type':'policy_profile',label:'Travel',main_node:'gone',native:JSON.stringify({route:{final:'cfg-gone-out'}})}];
 assert.deepEqual(nodeReferences(records,['gone']),[]);assert.ok(nodeReferences(records,['gone'],true).every(name=>name.startsWith('Travel')));
 assert.equal(nodeReferences(records,['live']).length,1);
 records.push({'.name':'group','.type':'node',group_nodes:['gone']});assert.equal(nodeReferences(records,['gone']).length,1);
});
