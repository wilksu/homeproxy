/**
 * Evaluate the module-level helpers of view/sfo/node.js in isolation.
 *
 * The helpers are plain functions in the view source, so they can be lifted
 * out and exercised with the same dependency names the view passes them.
 */
import fs from 'node:fs';

const source = fs.readFileSync('htdocs/luci-static/resources/view/sfo/node.js', 'utf8');
const start = source.indexOf('function deleteNodes');
const end = source.indexOf('\nfunction allowInsecureConfirm', start);

if (start < 0 || end < 0)
	throw new Error('the node view helper block moved; update tests/support/node-view.mjs');

const body = source.slice(start, end);

export function loadNodeHelpers(deps = {}) {
	const names = ['uci', 'ui', 'E', '_', 'requestAnimationFrame', 'callClientUpdate'];
	const values = [
		{ sections: () => [] },
		{ addNotification: () => {} },
		(tag, attrs, children) => ({ tag, attrs, children, closest: () => null, querySelectorAll: () => [] }),
		value => value,
		callback => callback(),
		async () => ({})
	];

	names.forEach((name, index) => {
		if (deps[name])
			values[index] = deps[name];
	});

	const load = new Function(...names, `${body}\nreturn { deleteNodes, showInactiveRemovalModal, deleteNodesWithConfirmation, nodeReferences, confirmInactiveRemoval, subscriptionMatchesNode, isSubscriptionNode, subscriptionNodeIDs, validateSubscriptionURLs, removeNode, indexMapFieldsDuringDependencyCheck };`);
	return load(...values);
}

export { source as nodeViewSource };
