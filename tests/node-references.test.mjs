import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { loadNodeHelpers, nodeViewSource } from './support/node-view.mjs';
import { parseValue } from './support/luci-form.mjs';

test('empty subscription filter keywords are removed by normal form parsing', () => {
	const start = nodeViewSource.indexOf("o = s.taboption('subscription', form.DynamicList, 'filter_keywords'");
	const end = nodeViewSource.indexOf("o = s.taboption('subscription', form.Value, 'user_agent'", start);
	const field = { option: 'filter_keywords', rmempty: true, default: null, depends() {},
		cfgvalue: () => ['old pattern'], formvalue: () => [] };
	new Function('s', 'form', '_', 'let o; ' + nodeViewSource.slice(start, end))(
		{ taboption: () => field }, { DynamicList: {} }, value => value);
	assert.deepEqual(parseValue(field, 'subscription'), { writes: [], removed: ['filter_keywords'] });
});

test('remove subscriptions detects selected nodes, groups and dial dependencies', () => {
 const { nodeReferences } = loadNodeHelpers();
 const records = [
  {'.name':'config',active_policy:'profile_custom'},
  { '.name': 'profile_custom', '.type': 'policy_profile', main_node: 'sub' },
  { '.name': 'manual', '.type': 'node', group_nodes: ['sub'], group_default: 'sub', node_detour: 'sub' }
 ];
 assert.equal(nodeReferences(records, ['sub']).length, 4);
 assert.deepEqual(nodeReferences(records, ['unreferenced']), []);
 assert.deepEqual(nodeReferences([{ '.name': 'sub', '.type': 'node', group_nodes: ['sub2'] }], ['sub', 'sub2']), []);
});

test('the UI and subscription updater protect the same reference fields', () => {
	const updater = fs.readFileSync('root/etc/sfo/scripts/update_subscriptions.uc', 'utf8');
	const readFields = source => {
		const match = source.match(/const fields = (\{[\s\S]*?\n\s*\});/);
		assert.ok(match, 'reference field table must remain discoverable');
		return new Function(`return (${match[1]});`)();
	};

	assert.deepEqual(readFields(nodeViewSource), readFields(updater));
});

test('a node from a removed subscription is not reclassified as manual', () => {
	const values = {
		orphan: { grouphash: 'old_hash' },
		manual: { grouphash: null }
	};
	const { isSubscriptionNode } = loadNodeHelpers({
		uci: { get: (_config, section_id, option) => values[section_id]?.[option] }
	});
	const subscriptions = [{ hash: 'old_hash', configured: false }];

	assert.equal(isSubscriptionNode('sfo', 'orphan', subscriptions), true);
	assert.equal(isSubscriptionNode('sfo', 'manual', subscriptions), false);
});

test('subscriptionMatchesNode matches nodes by grouphash', () => {
	const nodes = {
		owned_by_b: { grouphash: 'hash_b' },
		owned_by_a: { grouphash: 'hash_a' }
	};
	const { subscriptionMatchesNode } = loadNodeHelpers({
		uci: { get: (_config, section, field) => nodes[section]?.[field] }
	});
	const a = { hash: 'hash_a' };
	const b = { hash: 'hash_b' };

	assert.equal(subscriptionMatchesNode('sfo', 'owned_by_b', a), false);
	assert.equal(subscriptionMatchesNode('sfo', 'owned_by_b', b), true);
	assert.equal(subscriptionMatchesNode('sfo', 'owned_by_a', a), true);
});

test('bulk cleanup recognizes grouphash-owned nodes only', () => {
	const { subscriptionNodeIDs } = loadNodeHelpers();
	assert.deepEqual(subscriptionNodeIDs([
		{ '.name': 'sub1', '.type': 'node', grouphash: 'hash_one' },
		{ '.name': 'manual', '.type': 'node' },
		{ '.name': 'other', '.type': 'sfo', grouphash: 'not-a-node' }
	]), ['sub1']);
});

test('bulk cleanup waits for other fields to validate before removing nodes', async () => {
	const anchor = nodeViewSource.indexOf("'_remove_subscriptions'");
	const start = nodeViewSource.indexOf('o.onclick = function() {', anchor);
	const end = nodeViewSource.indexOf('\n\t\t}', start);
	assert.ok(anchor >= 0 && start >= 0 && end > start);
	const sections = [
		{ '.name': 'sub_node', '.type': 'node', grouphash: 'hash_one' },
		{ '.name': 'manual', '.type': 'node' }
	];
	const removed = [];
	const uci = {
		sections: () => sections,
		remove: (_config, id) => removed.push(id)
	};
	const { subscriptionNodeIDs, nodeReferences, deleteNodesWithConfirmation } = loadNodeHelpers({
		callClientUpdate: async req => { removed.push(...req.ids); return {}; }
	});
	const click = new Function('uci', 'subscriptionNodeIDs', 'nodeReferences', 'deleteNodesWithConfirmation', 'ui', 'E', '_', 'data',
		`const o = {}; ${nodeViewSource.slice(start, end + 4)}; return o.onclick;`)(
		uci, subscriptionNodeIDs, nodeReferences, deleteNodesWithConfirmation, { addNotification: () => {} }, () => {}, value => value, ['sfo']);
	const map = {
		readonly: false,
		invalid: true,
		save(cb) { return this.invalid ? Promise.reject(new Error('other field invalid')) : Promise.resolve().then(cb); }
	};

	await assert.rejects(click.call({ map }), /other field invalid/);
	assert.deepEqual(removed, []);
	map.invalid = false;
	await click.call({ map });
	assert.deepEqual(removed, ['sub_node']);
});

test('the subscription save button leaves a displayed save failure handled', async () => {
	const anchor = nodeViewSource.indexOf("'_save_subscriptions'");
	const start = nodeViewSource.indexOf('o.onclick = function() {', anchor);
	const end = nodeViewSource.indexOf('\n\t\t}', start);
	assert.ok(anchor >= 0 && start >= 0 && end > start);
	let applied = 0;
	const click = new Function('ui', `const o = {}; ${nodeViewSource.slice(start, end + 4)}; return o.onclick;`)({
		changes: { apply: () => { applied++; } }
	});

	await click.call({ map: { save: () => Promise.reject(new Error('shown by Map.save')) } });
	assert.equal(applied, 0);
	await click.call({ map: { save: () => Promise.resolve() } });
	assert.equal(applied, 1);
});

test('subscription URLs accept only unique HTTP and HTTPS sources', () => {
	const { validateSubscriptionURLs } = loadNodeHelpers();

	assert.equal(validateSubscriptionURLs([
		'http://one.test/feed',
		'https://two.test/feed#Provider'
	]), null);
	for (const value of ['ftp://one.test/feed', 'file:///tmp/feed', 'not-a-url', 'https://'])
		assert.equal(validateSubscriptionURLs([value])?.code, 'invalid', value);
	assert.deepEqual(validateSubscriptionURLs([
		'https://one.test/feed#Primary',
		'https://one.test/feed#Backup name'
	]), {
		code: 'duplicate',
		value: 'https://one.test/feed#Backup name',
		clean: 'https://one.test/feed'
	});
});

/** Everything one remove click touches: the row, its table, the buttons and UCI. */
function removalFixture({ fail, readonly, inactiveRefs = [], sections = [{ '.name': 'group', '.type': 'node', group_nodes: ['used'] }], showModal } = {}) {
	const calls = [];
	const notices = [];
	const table = { name: 'table' };
	const row = {
		closest: selector => selector === '.tr' ? row : table,
		parentElement: { querySelectorAll: () => [button, next] },
		remove() { calls.push('row-remove'); }
	};
	const button = { name: 'button', closest: selector => selector === '.tr' ? row : table };
	const next = { name: 'next-button', focus() { calls.push('focus-next'); } };
	const data = {
		unload: config => calls.push(`data-unload:${config}`),
		load: async config => { calls.push(`data-load:${config}`); }
	};
	const { removeNode } = loadNodeHelpers({
		uci: { sections: () => sections },
		ui: { addNotification: (...args) => notices.push(args), showModal, hideModal() {} },
		requestAnimationFrame: callback => callback(),
		callClientUpdate: async req => {
			calls.push(`rpc:${req.operation}:${req.ids.join(',')}:${req.allow_inactive ? 'confirmed' : 'initial'}`);
			if (fail)
				return { error: typeof fail === 'string' ? fail : 'uci save rejected' };
			const list = typeof inactiveRefs === 'function' ? inactiveRefs(req) : inactiveRefs;
			const confirmed = Array.isArray(req.confirmed_inactive) ? req.confirmed_inactive : [];
			const missing = list.filter(ref => !confirmed.includes(ref));
			if (list.length && (!req.allow_inactive || missing.length)) {
				return {
					error: 'These nodes are referenced by inactive profiles: ' + list.join('; '),
					code: 'inactive_references',
					inactive_references: list
				};
			}
			return {};
		}
	});
	const section = {
		map: { config: 'sfo', readonly: !!readonly, data, reset() { calls.push('map-reset'); } }
	};

	return {
		calls,
		notices,
		remove: (sid, clearCurrentTarget = false) => {
			const ev = { currentTarget: button };
			const p = removeNode.call(section, sid, ev);
			if (clearCurrentTarget) ev.currentTarget = null;
			return p;
		}
	};
}

test('individual removal blocks referenced nodes without touching the configuration', () => {
	const { calls, notices, remove } = removalFixture();

	remove('used');

	assert.equal(notices.length, 1);
	assert.equal(notices[0][2], 'error');
	assert.match(String(notices[0][1].children), /still referenced/);
	assert.deepEqual(calls, []);
});

test('stale node tab prompts from authoritative server inactive references before deleting, even after modal clears currentTarget', async () => {
	let modalNodes, onModal;
	const nextModal = () => new Promise(resolve => { onModal = resolve; });
	const { calls, remove } = removalFixture({
		// Local cached UCI has NO inactive reference; server reports a newly added inactive reference.
		sections: [{ '.name': 'config', active_policy: 'profile_active' }],
		inactiveRefs: ['Travel · main_node'],
		showModal(_title, nodes) { modalNodes = nodes; onModal?.(nodes); }
	});

	let waitModal = nextModal();
	const pending = remove('unused', true);
	await waitModal;
	const flatten = n => [n, ...(Array.isArray(n?.children) ? n.children.flatMap(flatten) : n?.children && typeof n.children === 'object' ? flatten(n.children) : [])];
	const all = modalNodes.flatMap(flatten);
	assert.ok(all.some(n => n?.tag === 'li' && n.children === 'Travel · main_node'));

	const cancelBtn = all.find(n => n?.tag === 'button' && n.children === 'Cancel');
	cancelBtn.attrs.click();
	const cancelled = await pending;
	assert.deepEqual(cancelled, { cancelled: true });
	assert.deepEqual(calls, ['rpc:delete_nodes:unused:initial']);

	waitModal = nextModal();
	const pendingConfirm = remove('unused', true);
	await waitModal;
	const confirmBtn = modalNodes.flatMap(flatten).find(n => n?.tag === 'button' && (n.children === 'Delete' || n.children?.some?.(c => c === 'Delete' || c?.text === 'Delete')));
	await (confirmBtn.attrs?.click || confirmBtn.attributes?.click)();
	await pendingConfirm;

	assert.deepEqual(calls, [
		'rpc:delete_nodes:unused:initial',
		'rpc:delete_nodes:unused:initial',
		'rpc:delete_nodes:unused:confirmed',
		'row-remove',
		'focus-next',
		'data-unload:sfo',
		'data-load:sfo'
	]);
});

test('a failed removal reloads the package and keeps the row visible', async () => {
	const { calls, notices, remove } = removalFixture({ fail: 'These nodes are still referenced.' });

	await remove('unused');

	assert.deepEqual(calls, [
		'rpc:delete_nodes:unused:initial',
		'data-unload:sfo',
		'data-load:sfo',
		'map-reset'
	]);
	assert.ok(!calls.includes('row-remove'), 'the row must stay while the deletion was rejected');
	assert.equal(notices.length, 1);
	assert.equal(notices[0][2], 'error');
	assert.match(String(notices[0][1].children), /still referenced/);
});

test('a readonly map ignores removal requests', () => {
	const { calls, remove } = removalFixture({ readonly: true });

	remove('unused');

	assert.deepEqual(calls, []);
});

test('quick node apply changes only the active profile binding and respects readonly maps',async()=>{
 const start=nodeViewSource.indexOf("o = s.option(form.Button, '_apply'");
 const end=nodeViewSource.indexOf("\n\to = s.option(form.Value, 'label'",start);
 let template='global',saves=0,applies=0;const writes=[];
 const uci={get:(_c,s,k)=>s==='config'&&k==='active_policy'?'preset_global':k==='template'?template:null,set:(...args)=>writes.push(args)};
 const option={map:{save:async()=>{saves++;}}};
 const load=new Function('s','form','uci','ui','E','_','data','main_node','let o;{'+nodeViewSource.slice(start,end)+'return o;');
 const field=load({option:()=>option},{Button:{}},uci,{addNotification(){},changes:{apply(){applies++;}}},()=>({}),v=>v,['sfo'],'current');
 assert.equal(field.inputtitle('other'),'Apply');assert.equal(field.readonly,false);
 await field.onclick(null,'other');assert.equal(saves,1);assert.equal(applies,1);assert.deepEqual(writes[0],['sfo','preset_global','main_node','other']);
 option.map.readonly=true;await field.onclick(null,'other');assert.equal(saves,1);assert.equal(writes.length,2);
});
