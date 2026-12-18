/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2022-2025 ImmortalWrt.org
 */

'use strict';
'require dom';
'require form';
'require fs';
'require poll';
'require rpc';
'require ui';
'require view';

const css = `
.sfo-log-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .5rem; padding: .25rem .75rem .5rem; }
#log_textarea { padding: 0 .75rem .75rem; text-align: left; }
#log_textarea pre { padding: .75rem; word-break: break-all; white-space: pre-wrap; margin: 0; max-height: 30rem; overflow: auto; border-radius: 4px; border: 1px solid var(--border-color-medium, var(--border-color, color-mix(in srgb, currentColor 20%, transparent))); background: var(--background-color-medium, var(--surface-panel, color-mix(in srgb, currentColor 5%, transparent))); }
`;

const sfo_dir = '/var/run/sfo';

function getConnStat(o, site) {
	const callConnStat = rpc.declare({
		object: 'luci.sfo',
		method: 'connection_check',
		params: ['site'],
		expect: { '': {} }
	});

	const state = E('strong', { style: 'color: var(--text-color-medium, var(--muted-text, inherit)); opacity: .8' }, _('unchecked'));
	o.default = E('div', {}, [
		E('button', {
			type: 'button',
			class: 'btn cbi-button cbi-button-action',
			click: ui.createHandlerFn(this, () => {
				return L.resolveDefault(callConnStat(site), {}).then((ret) => {
					state.style.opacity = '1';
					if (ret.result) {
						state.style.color = 'var(--success-color-high, var(--success, #2e9e5b))';
						state.textContent = _('passed');
					} else {
						state.style.color = 'var(--error-color-high, var(--danger, #e05252))';
						state.textContent = _('failed');
					}
				});
			})
		}, [ _('Check') ]),
		' ',
		state
	]);
}

function getRuntimeLog(o) {
	const filename = o.option.split('_')[1];

	const callLogClean = rpc.declare({
		object: 'luci.sfo',
		method: 'log_clean',
		params: ['type'],
		expect: { '': {} }
	});

	const log_textarea = E('div', { id: 'log_textarea' },
		E('img', {
			src: L.resource('icons/loading.svg'),
			alt: _('Loading'),
			style: 'vertical-align:middle'
		}, _('Collecting data...'))
	);

	poll.add(L.bind(() => {
		return fs.read_direct(String.format('%s/%s.log', sfo_dir, filename), 'text')
		.then((res) => {
			dom.content(log_textarea, E('pre', {}, [ res.trim() || _('Log is empty.') ]));
		}).catch((err) => {
			const msg = err.toString().includes('NotFoundError')
				? _('Log file does not exist.')
				: _('Unknown error: %s').format(err);
			dom.content(log_textarea, E('pre', {}, [ msg ]));
		});
	}));

	return E('div', {}, [
		E('style', [ css ]),
		E('div', { class: 'sfo-log-toolbar' }, [
			E('small', {}, _('Refresh every %s seconds.').format(L.env.pollinterval)),
			E('button', {
				type: 'button',
				class: 'btn cbi-button cbi-button-action',
				click: ui.createHandlerFn(this, () => L.resolveDefault(callLogClean(filename), {}))
			}, [ _('Clean log') ])
		]),
		log_textarea
	]);
}

return view.extend({
	render() {
		const m = new form.Map('sfo');

		let s = m.section(form.NamedSection, 'config', 'sfo', _('Connection check'));
		s.anonymous = true;

		let o = s.option(form.DummyValue, '_check_baidu', _('BaiDu') + ' (HTTPS/TCP)');
		o.cfgvalue = L.bind(getConnStat, this, o, 'baidu');

		o = s.option(form.DummyValue, '_check_google', _('Google') + ' (HTTPS/TCP)');
		o.cfgvalue = L.bind(getConnStat, this, o, 'google');

		s = m.section(form.NamedSection, 'config', 'sfo', _('%s log').format(_('SFO')));
		s.anonymous = true;
		o = s.option(form.DummyValue, '_sfo_logview');
		o.render = L.bind(getRuntimeLog, this, o);

		return m.render();
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
