/**
 * Boot view/sfo/client.js far enough to inspect the form it builds.
 *
 * render() only assembles a form.Map, so a recording Map reveals which
 * choices each selector ends up with and lets the real option callbacks run -
 * the parts of the client page that decide whether a stored value is still
 * representable in the UI.
 */
import fs from 'node:fs';

import { loadPolicyUI, loadPolicyTables, loadPolicyDraft, loadPolicyEditor, loadProfileStore, loadPolicyTransfer } from './policy-ui.mjs';
import { createElement } from './luci-form.mjs';

/* LuCI installs these on String.prototype from luci.js. */
if (!String.prototype.format) {
	Object.defineProperty(String.prototype, 'format', {
		writable: true,
		configurable: true,
		value(...args) {
			let index = 0;
			return String(this).replace(/%([a-z%])/gi, (match, token) => {
				if (token === '%')
					return '%';
				if (token === 's')
					return String(args[index++]);
				return match;
			});
		}
	});
	if (!String.format) {
		String.format = (template, ...args) => String.prototype.format.apply(template, args);
	}
}

/** Stand-in for any form element: records children and option values. */
export class Recorder {
	static instances = [];

	constructor(name) {
		this.name = name;
		this.keylist = [];
		this.vallist = [];
		this.children = [];
		this.tabs = {};
		this.tab_names = [];
		this.parent = null;
		Recorder.instances.push(this);
	}

	static extend(definition) {
		return class extends Recorder {
			constructor(...args) {
				super(...args);
				Object.assign(this, definition);
			}
		};
	}

	static get __name__() { return 'CBI.Recorder'; }

	value(key, label) {
		/* LuCI appends through concat so a deleted keylist revives itself. */
		this.keylist = (this.keylist || []).concat(key);
		this.vallist = (this.vallist || []).concat(label == null ? key : label);
	}

	section(...args) {
		return this.child(`section:${typeof args[0] === 'string' ? args[0] : (args[1] ?? 'anonymous')}`);
	}

	taboption(tab, widget, option, title, ...args) {
		const created = this.option(widget, option, title);
		created.option = option;
		if (typeof title === 'function') created.subsection.section = args[0];
		created.tabName = tab;
		return created;
	}

	option(widget, option, title) {
		const created = this.child(typeof option === 'string' ? option : `field:${title}`);

		/* Section flavoured options expose the subsection the view configures. */
		created.option=option;
		created.widget=widget;
		created.subsection = created.child(`subsection:${option ?? title}`);
		return created;
	}

	child(name) {
		const created = new Recorder(`${this.name}#${name}`);
		created.parent = this;
		this.children.push(created);
		return created;
	}

	tab(name, title) {
		if (this.tab_names.includes(name))
			throw new Error(`Tab already declared: ${name}`);
		this.tab_names.push(name);
		this.tabs[name] = title;
	}

	/** LuCI classes expose super() to option callbacks. */
	super(method, ...args) {
		if (method === 'load')
			return this.loaded_value ?? null;
		if (method === 'renderWidget')
			return createElement('div', { class: 'cbi-value-field' });
		return undefined;
	}

	renderFrame() { return createElement('div', {class:'cbi-value'}); }
	render() { return Promise.resolve(createElement('div', { class: 'cbi-section' })); }
	renderUCISection() { return Promise.resolve(createElement('div')); }
	checkDepends() {}

	/** Every element the view assigns callbacks or flags onto. */
	depends(key, value) {
		this.deps ??= [];
		this.deps.push(typeof key === 'object' ? key : { [key]: value });
	}
	addremove() {}

	find(needle) {
		for (const child of this.children) {
			if (child.name === needle || child.name.endsWith(`#${needle}`))
				return child;
			const found = child.find(needle);
			if (found)
				return found;
		}
		return null;
	}

}

/** A uci stand-in backed by a list of sections, as views see them. */
export function uciFixture(sections) {
	const byID = new Map(sections.map(section => [section['.name'], section]));

	return {
		get(config, section_id, option) {
			const section = byID.get(section_id);

			if (option == null)
				return section ?? null;

			return section && Object.prototype.hasOwnProperty.call(section, option) ? section[option] : null;
		},
		sections(config, type, callback) {
			const matching = sections.filter(section => !type || section['.type'] === type);

			if (typeof callback === 'function')
				matching.forEach(section => callback(section));

			return matching;
		},
		get_first(config, type, option) {
			const section = sections.find(entry => entry['.type'] === type);
			return section ? (option == null ? section['.name'] : section[option]) : null;
		},
		set(config, id, key, value) { byID.get(id)[key] = value; },
		unset(config, id, key) { delete byID.get(id)[key]; },
		add() { return 'new000000'; },
		remove() {},
		load: () => Promise.resolve([]),
		unload() {},
		save: () => Promise.resolve(),
		commit: () => Promise.resolve(),
		state: { values: {}, changes: {}, creates: {}, deletes: {} }
	};
}

export function loadClientView({ sfo, uci, features, hosts = {}, catalog, update, service = () => Promise.resolve({}), pollCallbacks = [], editor, preview, uiOverrides = {}, windowEvents = {}, confirm = () => true } = {}) {
	const source = fs.readFileSync('htdocs/luci-static/resources/view/sfo/client.js', 'utf8');
    sfo.getBuiltinFeatures=()=>Promise.resolve(features);
	class RecordingMap extends Recorder {
		constructor(...args) { super(...args); this.data = uci; }
		parse() { return Promise.resolve(); }
		save() { return this.parse().then(() => uci.save()); }
		reset() { return Promise.resolve(); }
	}
	class RecordingJSONMap extends RecordingMap {
        constructor(data) { super('sfo'); this.values=structuredClone(data); this.config='json'; }
        section(...args) {
            const section=super.section(...args), id=args[1];
            const original=section.option.bind(section);
            section.option=(widget,key,title)=>{const field=original(widget,key,title);field.formvalue=()=>this.values[id]?.[key];return field;};
            return section;
        }
        async render() {
            this.root=createElement('div',{class:'cbi-map'});
            for(const section of this.children) for(const field of section.children) {
                const frame=field.renderFrame();frame.setAttribute('data-name',field.option);
                const matches=frame.matches;frame.matches=selector=>selector==='[data-name="'+field.option+'"]'||matches(selector);
                if(field.cfgvalue)frame.appendChild(field.cfgvalue());
                this.root.appendChild(frame);
            }
            return this.root;
        }
    }
    const defaultCatalog=()=>{
        const active=uci.get('sfo','config','active_policy')||'test_profile',p=uci.get('sfo',active)||{},template=p.template||'global';
        return {profiles:[{id:active,label:'Test profile',template,main_node:p.main_node||'nil',dns_server:'8.8.8.8',china_dns_server:'223.5.5.5',sniff:'1',native:template==='custom'?(p.native||JSON.stringify({route:{rules:[],rule_set:[],final:'direct-out'},dns:{servers:[{type:'local',tag:'dns'}],rules:[],final:'dns'}})):null}],core:{proxy_mode:'redirect_tproxy',ipv6_support:'1',bind_interface:'',log_level:'warn',tcpip_stack:'system',udp_mapping:'endpoint_independent',udp_filtering:'endpoint_independent',udp_timeout:'',udp_nat_max:''},active,enabled:true,revision:'revision',control:{},running:{client:true,server:false},runtime:{id:active,label:'Test profile'}};
    };
    const classes = {
        JSONMap: RecordingJSONMap,
		Map: RecordingMap,
		NamedSection: Recorder,
		TypedSection: Recorder,
		GridSection: Recorder,
		TableSection: Recorder,
		JSONSection: Recorder,
		AbstractSection: Recorder,
		Value: Recorder,
		ListValue: Recorder,
		DynamicList: Recorder,
		MultiValue: Recorder,
		Flag: Recorder,
		TextValue: Recorder,
		DummyValue: Recorder,
		Button: Recorder,
		SectionValue: Recorder,
		NetworkValue: Recorder,
		JSONValue: Recorder
	};
	const scope = {
		baseclass: { extend: definition => definition },
		form: new Proxy(classes, { get: (target, key) => target[key] ?? Recorder }),
		fs: { read: () => Promise.resolve(''), list: () => Promise.resolve([]), lines: () => Promise.resolve('') },
		network: { getHostHints: () => Promise.resolve({ hosts }), list: () => Promise.resolve([]), getCMask: () => 24 },
		poll: { add: (callback, interval) => pollCallbacks.push({ callback, interval }) },
		rpc: { declare: definition => definition.object === 'service' ? service : definition.method==='client_get' ? ()=>Promise.resolve(catalog||defaultCatalog()) : definition.method==='client_update' ? update||(()=>Promise.resolve({error:'unexpected save'})) : definition.method==='client_status' ? ()=>Promise.resolve(service()).then(response=>({running:{client:response?.sfo?.instances?.['sing-box-c']?.running===true}})) : definition.method==='access' ? ()=>Promise.resolve(true) : definition.method==='policy_get' && preview ? preview : ()=>Promise.resolve({}) },
		uci,
		ui: {
			addNotification: () => {},
			changes: { apply: () => {} },
			showModal: () => {},
			hideModal: () => {},
			createHandlerFn: (self, name, ...pre) => (...args) => self[name]?.(...pre, ...args),
			inputConfirm: () => true, ...uiOverrides,
            showModal: (title,nodes,classname)=>{if(classname&&/\s/.test(classname))throw new Error("LuCI modal class must be one DOM token");return uiOverrides.showModal?.(title,nodes,classname); }
		},
		validation: { types: new Proxy({}, { get: () => () => true }) },
		view: { extend: definition => definition },
		fwtool: {
			addIPOption: (section, name, title) => section.option(null, name ?? title),
			addMACOption: (section, name, title) => section.option(null, name ?? title),
			hintExpirePolicy: () => {},
			renderSystemRulesHelp: () => createElement('div')
		},
		widgets: new Proxy({}, { get: () => Recorder }),
		profileStore: loadProfileStore(), policyTransfer: loadPolicyTransfer(), sfo, policyUI: loadPolicyUI(), policyTables: loadPolicyTables(), policyDraft: loadPolicyDraft(), policyEditor: editor || loadPolicyEditor(),
		L: {
			env: {}, resource: path => '/luci-static/resources/' + path,
			url: path => '/cgi-bin/luci/' + path,
			toArray: value => value == null ? [] : (Array.isArray(value) ? value : [value]),
			bind: (fn, self, ...pre) => (...args) => fn.apply(self, [...pre, ...args]),
			error: (...args) => { throw new Error(args.join(' ')); },
			naturalCompare: new Intl.Collator(undefined, { numeric: true }).compare
		},
		E: (...args) => createElement(...args),
		_: value => value,
		feature: () => false,
		document: null,
		window: { addEventListener: (name, callback) => { windowEvents[name] = callback; } },
		confirm
	};
 scope.policyTransfer=loadPolicyTransfer({ui:scope.ui});
 if(!editor)scope.policyEditor=loadPolicyEditor({form:scope.form,ui:scope.ui,sfo});
	const names = Object.keys(scope);
	const definition = new Function(...names, source)(...names.map(name => scope[name]));

	return { definition, features, pollCallbacks };
}

/** Build the client page form and return its recording root map element. */
export async function renderClientForm({ definition, features }, config, hosts = {}, catalog = {}, service = null) {
	Recorder.instances.length = 0;
	const loaded=await definition.load();
	const rendered = await definition.render([config, features, { hosts }, service?.profiles?service:loaded[3],true]);

	const map = Recorder.instances.find(instance => instance.sfoRole === 'profile');

	if (!map)
		throw new Error('the client view did not build a map named sfo');

	map.rendered = rendered;
    map.core=Recorder.instances.find(instance=>instance.sfoRole==='core');
    map.access=Recorder.instances.find(instance=>instance.sfoRole==='access');
	return map;
}
