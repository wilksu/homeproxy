/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require form';
'require network';
'require poll';
'require rpc';
'require uci';
'require ui';
'require sfo.policy as policyUI';
'require sfo.policy_tables as policyTables';
'require sfo.policy_draft as policyDraft';
'require sfo.policy_editor as policyEditor';
'require sfo.profile_store as profileStore';
'require sfo.policy_transfer as policyTransfer';
'require view';
'require sfo as sfo';
'require tools.widgets as widgets';

const getClient = rpc.declare({object:'luci.sfo',method:'client_get',expect:{'':{}}});
const getClientStatus = rpc.declare({object:'luci.sfo',method:'client_status',expect:{'':{}}});
const updateClient = rpc.declare({object:'luci.sfo',method:'client_update',params:['request'],expect:{'':{}}});
const canWrite = rpc.declare({object:'session',method:'access',params:['scope','object','function'],expect:{access:false}});
const getPolicies = rpc.declare({ object: 'luci.sfo', method: 'policy_get', params: ['profile', 'parameters'], expect: { '': {} } });
const profileNames = {
 global: _('Global proxy'),
 gfwlist: _('GFW domain list'),
 bypass_mainland_china: _('Bypass mainland China'),
 proxy_mainland_china: _('Only proxy mainland China'),
 custom: _('Custom policy')
};

function fullWidth(option) {
 const renderFrame = option.renderFrame;
 option.renderFrame = function(...args) {
  const frame = renderFrame.apply(this, args);
  frame.classList.add('sfo-full-width');
  return frame;
 };
 return option;
}

function sourceHints(hosts) {
 const hints = { ipv4: new Map(), ipv6: new Map(), mac: new Map() };
 for (const [mac, host] of Object.entries(hosts || {})) {
  const addresses = { ipv4: L.toArray(host.ipaddrs || host.ipv4), ipv6: L.toArray(host.ip6addrs || host.ipv6) };
  for (const family of ['ipv4', 'ipv6']) for (const address of addresses[family])
   if (!hints[family].has(address)) hints[family].set(address, host.name ? address + ' (' + host.name + ')' : address);
  hints.mac.set(mac, mac + (host.name ? ' (' + host.name + ')' : addresses.ipv4[0] ? ' (' + addresses.ipv4[0] + ')' : ''));
 }
 return hints;
}

const proxyDNSChoices = [
 ['https://1.1.1.1/dns-query', _('Cloudflare DoH')],
 ['https://dns.alidns.com/dns-query', _('AliDNS DoH')],
 ['https://dns.google/dns-query', _('Google DoH')],
 ['1.1.1.1', _('Cloudflare DNS (1.1.1.1)')],
 ['8.8.8.8', _('Google DNS (8.8.8.8)')],
 ['223.5.5.5', _('AliDNS (223.5.5.5)')]
];
const directDNSChoices = [
 ['223.5.5.5', _('AliDNS (223.5.5.5)')],
 ['119.29.29.29', _('Tencent DNS (119.29.29.29)')],
 ['1.1.1.1', _('Cloudflare DNS (1.1.1.1)')],
 ['8.8.8.8', _('Google DNS (8.8.8.8)')],
 ['https://1.1.1.1/dns-query', _('Cloudflare DoH')]
];

return view.extend({
 handleSave: null, handleSaveApply: null, handleReset: null,
 load() {
  return Promise.all([uci.load('sfo'),sfo.getBuiltinFeatures(),network.getHostHints().catch(()=>({hosts:{}})),getClient(),canWrite('uci','sfo','write')]);
 },
 async render(data) {
  if(data[3]?.error || !Array.isArray(data[3]?.profiles))throw new Error(data[3]?.error||_('Unable to load client profiles.'));
  const features=data[1],readonly=data[4]!==true,hints=sourceHints(data[2]?.hosts),labels=Object.create(null),sources=Object.create(null),counts=Object.create(null);
  for(const source of sfo.getSubscriptionInfo('sfo'))sources[source.hash]=source;
  uci.sections('sfo','node',node=>{let label='['+node.type+'] '+(node.label||node['.name']);if(node.address)label+=' ('+node.address+(node.port?':'+node.port:'')+')';if(sources[node.grouphash])label+=' — '+sources[node.grouphash].title;labels[node['.name']]=label;counts[label]=(counts[label]||0)+1;});
  for(const id of Object.keys(labels))if(counts[labels[id]]>1)labels[id]+=' · '+id.slice(-6);
  const store=profileStore.create(data[3],record=>({allowDangling:()=>record.id!==statusSnapshot.active,outbounds:()=>['direct-out','main-out',...Object.keys(labels).map(id=>'cfg-'+id+'-out')],externalDNS:()=>{
   const used=new Set(),queue=[];if(record.main_node&&record.main_node!=='nil')queue.push(record.main_node);
   const visit=value=>{if(typeof value==='string'){const id=/^cfg-(.+)-out$/.exec(value)?.[1];if(id)queue.push(id);}else if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')Object.values(value).forEach(visit);};
   try{visit(JSON.parse(record.native));}catch(_){}
   while(queue.length){const id=queue.pop();if(used.has(id))continue;used.add(id);const node=uci.get('sfo',id);if(node){queue.push(...(node.group_nodes||[]));if(node.node_detour)queue.push(node.node_detour);}}
   return [...used].map(id=>uci.get('sfo',id)).filter(node=>node?.node_domain_resolver).map(node=>({name:node.label||node['.name'],resolver:node.node_domain_resolver}));
  }}));
  let selected=data[3].active,busy=false,statusSnapshot=data[3],profileEditor,accessEditor,coreEditor,renderEpoch=0;
  const root=E('div',{id:'sfo-client'}),coreHost=E('div'),accessHost=E('div'),profileHost=E('div'),profileMessage=E('p',{class:'sfo-workspace-message',role:'status','aria-live':'polite'}),accessMessage=E('p',{class:'sfo-workspace-message',role:'status','aria-live':'polite'});
  const profileWarning=E('p',{class:'sfo-missing-node',role:'alert'});
  const coreMessage=E('p',{class:'sfo-workspace-message',role:'status','aria-live':'polite'});
  const coreDirty=E('span',{class:'sfo-dirty',role:'status'}),accessDirty=E('span',{class:'sfo-dirty',role:'status'}),profileDirty=E('span',{class:'sfo-dirty',role:'status'});
  const workspaceTabs=[];
  function showWorkspace(id,focus=false) {
   profileEditor?.capture();accessEditor?.capture();coreEditor?.capture();
   for(const entry of workspaceTabs){const active=entry.id===id;entry.panel.hidden=!active;entry.tab.setAttribute('aria-selected',String(active));entry.tab.setAttribute('tabindex',active?'0':'-1');entry.item.classList.toggle('cbi-tab',active);entry.item.classList.toggle('cbi-tab-disabled',!active);if(active&&focus)entry.tab.focus();}
   sync();
  }
  const runtimeState=E('strong',{id:'service_status',role:'status','aria-live':'polite'}),runtimeName=E('strong',{class:'sfo-running-profile'});
  let powerPending = null;
  const powerMessage = E('span', { class: 'sfo-power-message', role: 'status', 'aria-live': 'polite' });
  const enabled = E('button', {
   type: 'button', class: 'btn sfo-power-toggle', role: 'switch',
   'aria-label': _('Client power'), 'aria-checked': 'false',
   click: async () => {
    if (busy || readonly) return;
    powerPending = statusSnapshot.running?.client !== true;
    powerMessage.textContent = powerPending ? _('Starting client…') : _('Stopping client…');
    try {
     await run({ operation: 'set_enabled', enabled: powerPending });
     powerMessage.textContent = '';
    } catch (error) { powerMessage.textContent = error.message; }
    finally { powerPending = null; status(); }
   }
  });
  const switchButton=E('button',{type:'button',class:'btn',click:()=>{
   if(readonly||busy)return;profileEditor.capture();
   const options=E('select',{class:'cbi-input-select','aria-label':_('Switch profile')},store.profiles().map(p=>E('option',{value:p.id},policyName(p)+(p.id===statusSnapshot.active?' · '+_('Current'):''))));
   options.value=statusSnapshot.active;
   ui.showModal(_('Switch profile'),[E('label',{},[_('Profile'),options]),E('p',{},statusSnapshot.running?.client?_('The selected profile and its unsaved changes will be saved and activated. The core restarts only when required.'):_('Save and select the profile for the next start. The client remains stopped.')),E('div',{class:'right'},[
    E('button',{type:'button',class:'btn',click:ui.hideModal},_('Cancel')),E('button',{type:'button',class:'btn cbi-button-action',click:async()=>{const id=options.value;if(busy||readonly)return;ui.hideModal();try{if(await showProfile(id)!==false)await saveProfile(true);}catch(error){profileMessage.textContent=error.message;}}},_('Confirm'))])],'sfo-policy-modal');
  }},_('Switch profile'));
  const coreButton=E('button',{type:'button',class:'btn cbi-button-action',click:async()=>{try{await coreEditor.parse();await run({operation:'save_core',core:store.core()},null,false,true);coreMessage.textContent=_('Core environment saved.');}catch(error){coreMessage.textContent=error.message;}}},_('Save core environment'));
  const accessButton=E('button',{type:'button',class:'btn cbi-button-action',click:async()=>{try{await accessEditor.parse();await run({operation:'save_access',control:store.access()},null,true);accessMessage.textContent=_('Access control applied. The core was not restarted.');}catch(error){accessMessage.textContent=error.message;}}},_('Save access control'));
  const picker=E('select',{class:'cbi-input-select','aria-label':_('Profile to view or edit'),change:()=>showProfile(picker.value)});
  const save=E('button',{type:'button',class:'btn cbi-button-action',click:()=>saveProfile(false)}),activate=E('button',{type:'button',class:'btn',click:()=>confirmActivate()});
  const create=E('button',{type:'button',class:'btn',click:()=>createProfile(false)},_('New profile')),copy=E('button',{type:'button',class:'btn',click:()=>createProfile(true)},_('Duplicate')),remove=E('button',{type:'button',class:'btn cbi-button-negative',click:()=>deleteProfile()},_('Delete'));
  const policyName=p=>p.template!=='custom'?profileNames[p.template]:p.id==='profile_custom'&&p.label==='Custom policy'?_('Custom policy'):p.label;
  const field=(section,tab,widget,key,title,description)=>{const option=tab?section.taboption(tab,widget,key,title,description):section.option(widget,key,title,description);option.retain=true;if(widget===form.DummyValue)option.parse=()=>Promise.resolve();return option;};
  function acceptNodeLabels(value) {
   if(!value)return false;
   const changed=JSON.stringify(Object.keys(labels).sort())!==JSON.stringify(Object.keys(value).sort());
   for(const id of Object.keys(labels))if(!Object.hasOwn(value,id))delete labels[id];
   for(const [id,label] of Object.entries(value))if(!Object.hasOwn(labels,id))labels[id]=label;
   return changed;
  }
  function status() {
   const running=statusSnapshot.running?.client===true;
   runtimeState.textContent=running?_('Running'):_('Stopped');runtimeState.dataset.state=running?'running':'stopped';
   enabled.textContent=powerPending!==null?(powerPending?_('Starting…'):_('Stopping…')):(running?_('Stop client'):_('Start client'));
   enabled.setAttribute('aria-checked',String(running));enabled.setAttribute('aria-busy',String(powerPending!==null));enabled.dataset.state=running?'running':'stopped';enabled.disabled=readonly||busy||powerPending!==null;
   if(running){const actual=statusSnapshot.runtime;const known=store.snapshot().profiles.find(p=>p.id===actual?.id);runtimeName.textContent=actual?(known?.template!=='custom'&&known?policyName(known):actual.label):_('Running profile unavailable');}
   else runtimeName.textContent=policyName(store.snapshot().profiles.find(p=>p.id===statusSnapshot.active)||store.snapshot().profiles[0]);
  }
  function sync() {
   if(!store.profiles().some(p=>p.id===selected))selected=statusSnapshot.active||store.profiles()[0].id;
   const p=store.entry(selected).record,active=statusSnapshot.active===selected,dirty=store.dirty(selected);
   const missing=[];if(p.main_node&&p.main_node!=='nil'&&!Object.hasOwn(labels,p.main_node))missing.push(p.main_node);
   try{missing.push(...policyTables.missingOutbounds(JSON.parse(store.record(selected).native||'{}'),labels));}catch(_){}
   profileWarning.textContent=missing.length?_('Node is missing — rebind required')+': '+[...new Set(missing)].join(', '):'';profileWarning.hidden=!missing.length;
   profileEditor?.map.root?.querySelector('[data-name="main_node"]')?.classList.toggle('sfo-missing-node',!!(p.main_node&&p.main_node!=='nil'&&!Object.hasOwn(labels,p.main_node)));
   save.textContent=_('Save current profile');save.disabled=busy||readonly||!dirty;save.hidden=false;
   activate.textContent=statusSnapshot.running?.client?_('Use this profile'):_('Select for next start');activate.disabled=busy||readonly||active||(p.template!=='custom'&&(!p.main_node||p.main_node==='nil'));remove.hidden=p.template!=='custom';
   copy.disabled=create.disabled=busy||readonly;remove.disabled=busy||readonly||active||p.template!=='custom';accessButton.disabled=busy||readonly||!store.accessDirty();picker.disabled=busy;
   coreButton.disabled=busy||readonly||!store.coreDirty();
   for(const [indicator,changed] of [[coreDirty,store.coreDirty()],[accessDirty,store.accessDirty()],[profileDirty,dirty]]){indicator.textContent=changed?_('Unsaved changes'):_('Saved');indicator.dataset.dirty=String(changed);}
   for(const entry of workspaceTabs)entry.badge.hidden=!(entry.id==='core'?store.coreDirty():entry.id==='access'?store.accessDirty():store.profiles().some(p=>store.dirty(p.id)));
   picker.replaceChildren(...[false,true].map(custom=>E('optgroup',{label:custom?_('My profiles'):_('Built-in profiles')},store.profiles().filter(p=>(p.template==='custom')===custom).map(p=>E('option',{value:p.id,selected:p.id===selected?'':null},policyName(p)+(p.id===statusSnapshot.active?' · '+_('Current'):'')+(store.dirty(p.id)?' · '+_('Unsaved changes'):''))))));
   switchButton.disabled=readonly||busy;root.classList.toggle('sfo-saving',busy);root.inert=busy;status();
  }
  async function run(request,id,accessSaved=false,coreSaved=false) {
   if(busy||readonly)return;
   busy=true;sync();
   try{const result=await updateClient({...request,revisions:store.revisionsFor(request)});if(result.error)throw new Error(result.error);store.accept(result,id,accessSaved,coreSaved);statusSnapshot=result;if(acceptNodeLabels(result.node_labels))profileEditor?.refresh();return result;}
   finally{busy=false;root.inert=false;sync();}
  }
  async function saveProfile(activateAfter) {
   if(readonly||busy)return;
   try {
    await profileEditor.parse();const record=store.record(selected),wasRunning=!!statusSnapshot.running?.client,wasActive=selected===statusSnapshot.active,changed=store.coreChanged(selected);
    await run({operation:activateAfter?'activate_profile':'save_profile',profile:record},record.id);
    profileEditor.refresh();
    profileMessage.textContent=activateAfter?_('Profile selected.'):wasRunning&&wasActive&&changed?_('Profile saved and activated.'):_('Profile saved. The running service was not restarted.');
   }catch(error){profileMessage.textContent=error.message;}
  }
  function confirmActivate() {
   if(readonly||busy)return;
   profileEditor.capture();const id=selected,p=store.entry(id).record;
   ui.showModal(_('Use this profile'),[E('p',{},statusSnapshot.running?.client?_('Save this profile and activate its policy and protocol sniffing?'):_('Save and select this profile for the next start? The core will remain stopped.')),
    E('p',{},_('Unsaved core environment and access control changes are kept in their own tabs.')),E('div',{class:'right'},[E('button',{type:'button',class:'btn',click:ui.hideModal},_('Cancel')),E('button',{type:'button',class:'btn cbi-button-action',click:()=>{if(selected!==id)return;ui.hideModal();saveProfile(true);}},_('Confirm'))])]);
  }

  async function createProfile(duplicate) {
   if (readonly || busy) return;
   profileEditor.capture();
   const origin = selected;
   const from = duplicate ? profileStore.clone(store.record(origin)) : null;
   const defaults = store.snapshot().defaults;
   if (!duplicate && !defaults) {
    profileMessage.textContent = _('Profile defaults are unavailable. Reload the page.');
    return;
   }
   const sourceName = from ? policyName(from) : '';
   const existingNames = new Set(store.profiles().map(policyName));
   const baseName = duplicate ? sourceName + ' · ' + _('Copy') : _('New profile');
   let suggested = baseName, suffix = 2;
   while (existingNames.has(suggested)) suggested = baseName + ' ' + suffix++;
   const model = new form.JSONMap({ create: { label: suggested, main_node: defaults?.main_node || 'nil' } });
   model.config = 'sfo_create';
   const section = model.section(form.NamedSection, 'create', 'create');
   let option = section.option(form.Value, 'label', _('Profile name'));
   option.rmempty = false;
   option.validate = (_id, value) => !value?.trim() ? _('A profile name is required.') :
    value.trim().length > 160 ? _('Use at most 160 characters.') :
    existingNames.has(value.trim()) ? _('A profile with this name already exists.') : true;
   const descriptions = {
    blank: [_('Blank policy'), _('Direct traffic by default, with no routing rules or rule sets.')],
    global: [profileNames.global, _('Proxy all traffic.')],
    gfwlist: [profileNames.gfwlist, _('Proxy GFW domains; direct other traffic.')],
    bypass_mainland_china: [profileNames.bypass_mainland_china, _('Direct China domains and IPs; proxy other traffic.')],
    proxy_mainland_china: [profileNames.proxy_mainland_china, _('Proxy China domains and IPs; direct other traffic.')]
   };
   let start = 'blank', closed = false, creating = false;
   const nodeRow = E('div', { class: 'sfo-create-node', hidden: true });
   const cards = E('fieldset', { class: 'sfo-starting-points' }, E('legend', {}, _('Starting point')));
   const summary = E('div', { class: 'sfo-create-summary' });
   const error = E('p', { class: 'sfo-editor-error', role: 'alert' });
   const hint = E('p', { class: 'sfo-create-note' }, _('Creates an unsaved draft and opens the editor. It does not switch the running profile.'));
   const group = 'sfo-start-' + policyTransfer.newID();
   if (!duplicate) {
    for (const [key, [title, description]] of Object.entries(descriptions)) {
     const radio = E('input', { type: 'radio', name: group, value: key, checked: key === start ? '' : null,
      change: () => { start = key; nodeRow.hidden = start === 'blank'; error.textContent = ''; } });
     cards.appendChild(E('label', { class: 'sfo-starting-point' }, [radio, E('span', {}, [E('strong', {}, title), E('small', {}, description)])]));
    }
    option = section.option(sfo.CBILazyListValue, 'main_node', _('Initial proxy node or group'));
    option.value('nil', _('Not selected'));
    option.lazyChoices = labels;
    for (const [key, label] of Object.entries(labels)) option.value(key, label);
    option.retain = true;
    option.rmempty = true;
   } else {
    summary.appendChild(E('strong', {}, sourceName));
    summary.appendChild(E('p', {}, _('Copies rules, DNS, node selections and protocol sniffing into an independent custom profile.')));
    if (store.dirty(origin)) summary.appendChild(E('p', { class: 'sfo-copy-draft' }, _('Includes the unsaved changes currently shown in this profile.')));
   }
   const node = await model.render();
   // The optional node selector follows the starting-point cards, outside the name row.
   if (!duplicate) {
    const row = node.querySelector('[data-name="main_node"]');
    if (row) nodeRow.appendChild(row);
    node.appendChild(cards); node.appendChild(nodeRow);
   }
   const content = E('div', { class: 'sfo-create-profile' }, [
    E('p', { class: 'sfo-create-intro' }, duplicate ? _('Duplicate the current profile with a new name.') : _('Start with an empty policy or use a preset as a template.')),
    ...(duplicate ? [summary] : []), node, hint, error
   ]);
   const cancel = () => { closed = true; ui.hideModal(); };
   const submit = E('button', { type: 'button', class: 'btn cbi-button-action', click: async () => {
    if (creating || closed || selected !== origin) return;
    creating = true; submit.disabled = true; error.textContent = '';
    try {
     model.checkDepends(); await model.parse();
     const label = section.children.find(field => field.option === 'label').formvalue('create')?.trim();
     if (!label) throw new Error(_('A profile name is required.'));
     if (label.length > 160) throw new Error(_('Use at most 160 characters.'));
     if (store.profiles().some(p => policyName(p) === label)) throw new Error(_('A profile with this name already exists.'));
     const initialNode = duplicate ? from.main_node : section.children.find(field => field.option === 'main_node').formvalue('create') || 'nil';
     if (!duplicate && start !== 'blank' && (!initialNode || initialNode === 'nil')) throw new Error(_('Select a proxy node or group for this template.'));
     let record = duplicate ? profileStore.clone(from) : { ...profileStore.clone(defaults), main_node: initialNode };
     if (duplicate ? from.template !== 'custom' : start !== 'blank') {
      const result = await getPolicies(duplicate ? from.template : start, { dns_server: record.dns_server, china_dns_server: record.china_dns_server });
      if (result.error || !result.policy) throw new Error(result.error || _('Unable to load policy. Reload the page.'));
      record.native = JSON.stringify(result.policy);
     }
     if (closed || !content.isConnected || selected !== origin) return;
     record = { ...record, id: policyTransfer.newID(), label, template: 'custom' };
     // Validate the complete copy without normalizing or discarding advanced native fields.
     policyDraft.create(record.native).validate();
     store.add(record); closed = true; ui.hideModal();
     await showProfile(record.id);
     profileMessage.textContent = duplicate ? _('Copy created as an unsaved draft. Review it, then save when ready.') : _('New profile created as an unsaved draft. Review it, then save when ready.');
    } catch (failure) { error.textContent = failure.message; }
    finally { creating = false; submit.disabled = false; }
   } }, duplicate ? _('Create copy') : _('Create and edit'));
   if (selected !== origin || busy) return;
   ui.showModal(duplicate ? _('Duplicate profile') : _('New profile'), [content, E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: cancel }, _('Cancel')), submit])], 'sfo-policy-modal');
  }
  function importProfile(origin) {
   if(readonly||busy)return;profileEditor.capture();const id=selected;
   policyTransfer.openImport({labels,defaults:store.snapshot().defaults,existingNames:()=>store.profiles().map(policyName),origin,isCurrent:()=>!busy&&selected===id,
    onImport:async record=>{const entry=store.add(record);if(entry.error){store.removeLocal(record.id);throw entry.error;}try{await showProfile(record.id);}catch(error){store.removeLocal(record.id);await showProfile(id);throw error;}profileMessage.textContent=_('Imported as an unsaved draft. Review it, then save when ready.');}});
  }
  function deleteProfile() {
   if(readonly||busy)return;const id=selected,p=store.entry(id).record;if(p.template!=='custom'||id===statusSnapshot.active)return;
   ui.showModal(_('Delete profile?'),[E('p',{},p.label),E('p',{},_('The current profile and access control will remain unchanged.')),E('div',{class:'right'},[E('button',{type:'button',class:'btn',click:ui.hideModal},_('Cancel')),E('button',{type:'button',class:'btn cbi-button-negative',click:async()=>{ui.hideModal();try{if(store.snapshot().profiles.some(p=>p.id===id))await run({operation:'delete_profile',id},id);else store.removeLocal(id);await showProfile(statusSnapshot.active);}catch(error){profileMessage.textContent=error.message;}}},_('Delete'))])]);
  }
  async function showProfile(id) {
   profileEditor?.capture();
   if(id!==selected && store.dirty(selected) && !confirm(_('This profile has unsaved changes. Keep its draft and switch profiles?'))){picker.value=selected;return false;}
   profileEditor?.dispose();selected=id;const epoch=++renderEpoch;const draft=store.entry(id),p=draft.record,custom=p.template==='custom';
   const adapter={profile:{label:p.label,main_node:p.main_node,dns_server:p.dns_server,china_dns_server:p.china_dns_server,sniff:p.sniff}};
   const m=new form.JSONMap(adapter);m.config='sfo_profile';m.readonly=readonly;m.sfoRole='profile';
   const s=m.section(form.NamedSection,'profile','profile');s.addremove=false;
   for(const [tab,title] of [['basic',_('Basic Settings')],['routing_rule',_('Routing Rules')],['dns',_('DNS Settings')],['dns_server',_('DNS Servers')],['dns_rule',_('DNS Rules')],['ruleset',_('Rule Set')]])s.tab(tab,title);
   const fields=[];
   const basic=(widget,key,title,description)=>{const o=field(s,'basic',widget,key,title,description);o.readonly=readonly;if(o.readonly){const renderFrame=o.renderFrame;o.renderFrame=function(...args){const frame=renderFrame.apply(this,args);frame.classList.add('sfo-readonly-field');frame.setAttribute('aria-disabled','true');for(const control of frame.querySelectorAll('input, select, textarea, button'))control.disabled=true;for(const control of frame.querySelectorAll('[tabindex]'))control.setAttribute('tabindex','-1');return frame;};}fields.push(o);return o;};
   let o=basic(custom?form.Value:form.DummyValue,'label',_('Profile name'));o.rmempty=false;o.readonly=!custom||readonly;if(!custom)o.cfgvalue=()=>policyName(p);
   o=basic(sfo.CBILazyListValue,'main_node',_('Proxy node or group'));o.value('nil',_('Not selected'));o.lazyChoices=labels;for(const [key,label] of Object.entries(labels))o.value(key,label);if(p.main_node&&p.main_node!=='nil'&&!Object.hasOwn(labels,p.main_node))o.value(p.main_node,p.main_node+' · '+_('Node is missing — rebind required'));o.rmempty=false;
   o=basic(form.DummyValue,'_dns_hint',_('DNS Settings'));o.cfgvalue=()=>E('div',{},[_('Configure DNS in the DNS Servers tab.'),E('button',{type:'button',class:'btn cbi-button-link',click:()=>m.root.querySelector('[data-tab="dns_server"] > a')?.click()},_('Go to DNS Servers'))]);
   o=basic(form.Flag,'sniff',_('Protocol sniffing'));o.rmempty=false;
   let snapshot=null,previewKey=null,timer,disposed=false;const panels=new Map();
   const capture=()=>{if(!m.root)return;for(const option of fields){if(option.option.startsWith('_'))continue;const value=option.formvalue('profile');if(value==null)continue;if(option.option==='label'){if(custom)p.label=value;}else p[option.option]=value;}if(draft.model)p.native=draft.model.serialize();};
   const isCurrent=()=>!disposed&&selected===id;
   const editable=()=>custom&&!readonly&&!busy&&isCurrent()&&!!draft.model;
   const openDetails=(title,native,origin)=>ui.showModal(title,[policyTables.details(native,labels),E('div',{class:'right'},E('button',{type:'button',class:'btn',click:()=>{ui.hideModal();origin?.focus();}},_('Close')))],'sfo-policy-modal');
   const edited=()=>{capture();snapshot=draft.model.read();renderPanels();sync();};
   const edit=(kind,index,origin)=>policyEditor.open({kind,index,model:draft.model,labels,onCommit:edited,isCustom:editable,origin}).catch(error=>{profileMessage.textContent=error.message;});
   const actions={edit:(tab,index,origin)=>edit(tab==='dns'?'dns_settings':tab,index,origin),settings:(kind,origin)=>edit(kind,null,origin),
    move:(tab,index,direction)=>{try{draft.model.move(tab,index,direction);edited();}catch(error){profileMessage.textContent=error.message;}},
    remove:(tab,index)=>{const revision=draft.model.revision();const error=E('p',{class:'sfo-editor-error',role:'alert'});ui.showModal(_('Delete policy item?'),[E('p',{},_('This changes the draft only. Referenced items cannot be deleted.')),error,E('div',{class:'right'},[E('button',{type:'button',class:'btn',click:ui.hideModal},_('Cancel')),E('button',{type:'button',class:'btn cbi-button-negative',click:()=>{try{if(!editable()||revision!==draft.model.revision())throw new Error(_('The policy changed. Reopen this editor.'));draft.model.remove(tab,index);edited();ui.hideModal();}catch(failure){error.textContent=failure.message;}}},_('Delete'))])]);}
   };
   async function editPresetDNS(index,origin) {
    if(readonly||busy||!isCurrent())return;
    const key=index===0?'china_dns_server':'dns_server',old=p[key],formModel=new form.JSONMap({dns:{address:old}});
    const section=formModel.section(form.NamedSection,'dns','dns'),option=section.option(form.Value,'address',_('DNS server address'));
    for(const [value,label] of index===0?directDNSChoices:proxyDNSChoices)option.value(value,label);
    option.rmempty=false;
    const node=await formModel.render(),error=E('p',{class:'sfo-editor-error',role:'alert'});let closed=false,pending=false;
    if(!isCurrent())return;
    const close=()=>{closed=true;ui.hideModal();origin?.focus();};
    ui.showModal(index===0?_('Edit direct DNS'):_('Edit proxy DNS'),[node,E('p',{},_('Only the DNS address can be changed. Its tag and outbound are fixed.')),error,E('div',{class:'right'},[
     E('button',{type:'button',class:'btn',click:close},_('Cancel')),E('button',{type:'button',class:'btn cbi-button-action',click:async()=>{
      if(pending||closed||!isCurrent())return;pending=true;
      try {await formModel.parse();const address=option.formvalue('dns')?.trim();if(!address)throw new Error(_('A server address is required.'));
       const parameters={dns_server:p.dns_server,china_dns_server:p.china_dns_server,[key]:address};
       const result=await getPolicies(p.template,parameters);if(result.error||!result.policy)throw new Error(result.error||_('Unable to load policy. Reload the page.'));
       if(closed||!isCurrent())return;if(p[key]!==old)throw new Error(_('The policy changed. Reopen this editor.'));
       p[key]=address;preview.invalidate();previewKey=JSON.stringify([p.dns_server,p.china_dns_server]);snapshot=result.policy;renderPanels();sync();close();
      } catch(failure){if(!closed)error.textContent=failure.message;}finally{pending=false;}
     }},_('Confirm'))])],'sfo-policy-modal');
   }
   function renderPanels(error){for(const [tab,panel] of panels){panel.replaceChildren();if(error){panel.appendChild(E('p',{role:'alert'},error.message));continue;}if(!snapshot){panel.appendChild(E('p',{},_('Loading policy preview…')));continue;}
    const controls=editable()?actions:!custom&&!readonly&&tab==='dns_server'?{add:false,edit:(_tab,index,origin)=>editPresetDNS(index,origin)}:null;
    panel.appendChild(policyTables.render(tab,snapshot,labels,openDetails,controls));
   }}
   async function withNative(callback){try{capture();let native;if(custom){if(draft.error)throw draft.error;native=draft.model.read();}else{const result=await getPolicies(p.template,{dns_server:p.dns_server,china_dns_server:p.china_dns_server});if(result.error||!result.policy)throw new Error(result.error||_('Unable to load policy. Reload the page.'));native=result.policy;}if(isCurrent())callback(native);}catch(error){profileMessage.textContent=error.message;}}
   const tools=E('div',{class:'sfo-policy-tools'},[
    ...(!custom&&!readonly?[E('button',{type:'button',class:'btn',click:()=>{
     ui.showModal(_('Reset DNS addresses?'),[E('p',{},_('Restore only the proxy and direct DNS addresses. Nodes, runtime settings and access control stay unchanged.')),E('div',{class:'right'},[
      E('button',{type:'button',class:'btn',click:ui.hideModal},_('Cancel')),E('button',{type:'button',class:'btn cbi-button-action',click:()=>{if(!isCurrent())return;p.dns_server='https://1.1.1.1/dns-query';p.china_dns_server='223.5.5.5';preview.invalidate();previewKey=null;ensurePreview();sync();ui.hideModal();}},_('Reset draft'))])],'sfo-policy-modal');
    }},_('Reset DNS addresses'))]:[]),
    E('button',{type:'button',class:'btn',click:event=>withNative(native=>policyTransfer.openExport(native,policyName(p),event.currentTarget))},_('Export policy')),
    E('button',{type:'button',class:'btn',click:event=>withNative(native=>policyEditor.openJSON({title:custom?_('Edit native policy'):_('View native policy'),source:JSON.stringify(native,null,2),readonly:!custom||readonly,origin:event.currentTarget,isCurrent:editable,check:value=>draft.model.check(value),commit:value=>{draft.model.replace(value);edited();}}))},custom?_('View / edit native JSON'):_('View native policy'))
   ]);
   const preview=policyUI.latestPreview(getPolicies,value=>{if(!isCurrent())return;snapshot=value;renderPanels();},error=>{if(isCurrent())renderPanels(error);});
   function ensurePreview(){if(!isCurrent())return;capture();if(custom){snapshot=draft.model?.read();renderPanels(draft.error);return;}const key=JSON.stringify([p.dns_server,p.china_dns_server]);if(key===previewKey)return;previewKey=key;preview.load(p.template,{dns_server:p.dns_server,china_dns_server:p.china_dns_server});}
   for(const tab of ['routing_rule','dns','dns_server','dns_rule','ruleset']){o=fullWidth(field(s,tab,form.DummyValue,'_policy_'+tab,''));o.cfgvalue=()=>{const panel=E('div',{class:'sfo-policy-panel-body'});panels.set(tab,panel);return panel;};}
   const node=await m.render();if(epoch!==renderEpoch)return;
   profileEditor={map:m,capture,parse:async()=>{m.checkDepends();await m.parse();capture();if(draft.error)throw draft.error;if(draft.model?.dirty())draft.model.validate();},refresh:()=>{snapshot=custom?draft.model?.read():snapshot;renderPanels();sync();},dispose:()=>{disposed=true;clearTimeout(timer);preview.invalidate();}};
   node.addEventListener('cbi-tab-active',()=>ensurePreview(),true);
   for(const event of ['input','widget-change'])node.addEventListener(event,e=>{capture();sync();if(e.target.closest('[data-name="dns_server"], [data-name="china_dns_server"]')){preview.invalidate();previewKey=null;clearTimeout(timer);timer=setTimeout(ensurePreview,300);}});
   profileHost.replaceChildren(E('div',{class:'sfo-profile-heading'},[E('h3',{},policyName(p)),E('span',{},custom?_('Custom policy'):_('Rules are fixed. You can change the proxy node, the two DNS addresses and protocol sniffing.'))]),tools,node);
   ensurePreview();sync();
  }
  async function buildCore() {
   const c=store.core(),m=new form.JSONMap({config:c});m.config='sfo_core';m.readonly=readonly;m.sfoRole='core';
   const s=m.section(form.NamedSection,'config','config');s.addremove=false;
   const fields=[],add=(widget,key,title)=>{const option=field(s,null,widget,key,title);fields.push(option);return option;};
   let o;
   o=add(form.ListValue,'proxy_mode',_('Interception backend'));o.value('redirect',_('Redirect TCP'));if(features.sfo_has_tproxy)o.value('redirect_tproxy',_('Redirect TCP + TProxy UDP'));if(features.sfo_has_tun&&features.sfo_has_ip_full){o.value('redirect_tun',_('Redirect TCP + Tun UDP'));o.value('tun',_('Tun TCP/UDP'));}if(!o.keylist.includes(c.proxy_mode))o.value(c.proxy_mode,c.proxy_mode);o.rmempty=false;
   o=add(form.Flag,'ipv6_support',_('IPv6 support'));o.rmempty=false;
   o=add(widgets.DeviceSelect,'bind_interface',_('Default egress interface'));o.noaliases=true;o.description=_('Applies to all profiles. Empty enables automatic detection.');
   o=add(form.ListValue,'tcpip_stack',_('TCP/IP stack'));o.value('system',_('System'));if(features.with_gvisor){o.value('mixed',_('Mixed'));o.value('gvisor','gVisor');}if(!o.keylist.includes(c.tcpip_stack))o.value(c.tcpip_stack,c.tcpip_stack);for(const mode of ['redirect_tun','tun'])o.depends('sfo_core.config.proxy_mode',mode);o.rmempty=false;
   for(const key of ['udp_mapping','udp_filtering']){o=add(form.ListValue,key,key==='udp_mapping'?_('UDP NAT mapping'):_('UDP NAT filtering'));for(const [value,label] of [['endpoint_independent',_('Endpoint independent')],['address_dependent',_('Address dependent')],['address_and_port_dependent',_('Address and port dependent')]])o.value(value,label);for(const mode of ['redirect_tproxy','redirect_tun','tun'])o.depends('sfo_core.config.proxy_mode',mode);o.rmempty=false;}
   for(const [key,title,placeholder,hint] of [['udp_timeout',_('UDP NAT expiration time'),'300',_('Leave empty for the default timeout of 300 seconds.')],['udp_nat_max',_('Maximum UDP sessions'),'0',_('Leave empty or enter 0 for unlimited sessions.')]]){o=add(form.Value,key,title);o.datatype='and(uinteger,range(0,4294967295))';o.placeholder=placeholder;o.description=hint;for(const mode of ['redirect_tproxy','redirect_tun','tun'])o.depends('sfo_core.config.proxy_mode',mode);}
   o=add(form.ListValue,'log_level',_('Log level'));for(const level of ['trace','debug','info','warn','error','fatal'])o.value(level,level);o.rmempty=false;
   const capture=()=>{const next=store.core();for(const option of fields){const value=option.formvalue('config');if(value!=null)next[option.option]=value;}store.setCore(next);};
   const node=await m.render(),advanced=E('details',{class:'sfo-advanced-core'},E('summary',{},_('Advanced tuning')));
   // Move rendered rows within this map; every option keeps its original section and dependencies.
   const rows=['tcpip_stack','udp_mapping','udp_filtering','udp_timeout','udp_nat_max','log_level'].map(key=>node.querySelector('[data-name="'+key+'"]'));
   rows[0].parentNode.insertBefore(advanced,rows[0]);for(const row of rows)advanced.appendChild(row);
   coreEditor={map:m,capture,parse:async()=>{m.checkDepends();await m.parse();capture();}};
   for(const event of ['input','widget-change'])node.addEventListener(event,()=>{capture();sync();});coreHost.replaceChildren(node);
  }
  async function buildAccess() {
   const m=new form.JSONMap({control:store.access()});m.config='sfo_access';m.readonly=readonly;m.sfoRole='access';const s=m.section(form.NamedSection,'control','control');s.addremove=false;
   for(const [tab,title] of [['interface',_('Interface Control')],['sources',_('Source device selection')],['destinations',_('Destination bypass')]])s.tab(tab,title);
   const fields=[];const add=(tab,widget,key,title)=>{const option=field(s,tab,widget,key,title);fields.push(option);return option;};
   let o=add('interface',widgets.DeviceSelect,'listen_interfaces',_('Listen interfaces'));o.multiple=true;o.noaliases=true;o.description=_('Only process traffic from specific interfaces. Leave empty for all.');
   o=add('interface',form.Flag,'proxy_self',_('Intercept router traffic'));o.rmempty=false;o.description=_('Controls traffic initiated by the router itself. Save access control to take effect.');
   o=add('sources',form.ListValue,'lan_proxy_mode',_('Source device selection'));for(const [key,title] of [['disabled',_('All source devices')],['listed_only',_('Only listed source devices')],['except_listed',_('Exclude listed source devices')]])o.value(key,title);o.rmempty=false;
   for(const [prefix,mode] of [['lan_proxy','listed_only'],['lan_direct','except_listed']])for(const [family,datatype] of [['ipv4','or(ip4addr,cidr4)'],['ipv6','or(ip6addr,cidr6)'],['mac','macaddr']]){const key=prefix+(family==='mac'?'_mac_addrs':'_'+family+'_ips');o=add('sources',form.DynamicList,key,family==='mac'?_('Source MAC addresses'):_('Source addresses')+' · '+(family==='ipv4'?'IPv4':'IPv6'));o.datatype=datatype;o.depends('sfo_access.control.lan_proxy_mode',mode);for(const [value,label] of hints[family])o.value(value,label);}
   for(const family of ['ipv4','ipv6']){o=add('destinations',form.DynamicList,'bypass_'+family,_('Destination bypass')+' · '+(family==='ipv4'?'IPv4':'IPv6'));o.datatype=family==='ipv4'?'or(ip4addr,cidr4)':'or(ip6addr,cidr6)';}
   o=add('destinations',form.Flag,'bypass_cn_traffic',_('Bypass China IP ranges before core routing'));o.rmempty=false;o.description=_('Domain proxy and reject rules cannot override these firewall exclusions.');
   const capture=()=>{const next=store.access();for(const option of fields){const value=option.formvalue('control');if(value!=null)next[option.option]=value;}store.setAccess(next);};
   const node=await m.render();accessEditor={map:m,capture,parse:async()=>{m.checkDepends();await m.parse();capture();}};
   for(const event of ['input','widget-change'])node.addEventListener(event,()=>{capture();sync();});accessHost.replaceChildren(node);
  }
  root.appendChild(E('link',{rel:'stylesheet',href:L.resource('view/sfo/client.css')+(L.env.resource_version?'?v='+encodeURIComponent(L.env.resource_version):'')}));
  root.appendChild(E('header', {id:'status_bar',class:'sfo-status-bar'}, [
   E('strong', {class:'sfo-runtime-title'}, _('SFO client')), enabled, runtimeState,
   E('div', {class:'sfo-runtime-profile'}, [_('Current profile')+': ', runtimeName]), switchButton,
   E('span', {class:'sfo-core-version'}, 'sing-box '+(features.version||'—')),
   E('a', {class:'sfo-diagnostics',href:L.url('admin/services/sfo/status')}, _('Diagnostics')), powerMessage
  ]));
  const tablist=E('ul',{class:'cbi-tabmenu sfo-workspace-tabs',role:'tablist','aria-label':_('Client Settings')});root.appendChild(tablist);
  const panels=[
   ['profiles',_('Profiles'),E('section',{class:'sfo-profile-workspace'},[E('div',{class:'sfo-workspace-heading'},[E('h3',{},_('Profiles')),profileDirty]),E('div',{class:'sfo-profile-toolbar'},[E('label',{},[_('Profile to view or edit'),picker]),E('div',{class:'sfo-policy-tools'},[create,copy,remove,...(!readonly?[E('button',{type:'button',class:'btn',click:event=>importProfile(event.currentTarget)},_('Import policy'))]:[])])]),profileWarning,profileHost,E('footer',{class:'sfo-profile-footer'},[activate,save]),profileMessage])],
   ['access',_('Access Control'),E('section',{class:'sfo-access-workspace'},[E('div',{class:'sfo-workspace-heading'},[E('div',{},[E('h3',{},_('Access Control')),E('span',{class:'sfo-scope-label'},_('Global · firewall only')),accessDirty]),accessButton]),accessHost,E('p',{class:'sfo-policy-hint'},_('Applies independently without restarting the core. The scope stays the same when switching profiles.')),accessMessage])],
   ['core',_('Core Environment'),E('section',{class:'sfo-core-workspace'},[E('div',{class:'sfo-workspace-heading'},[E('div',{},[E('h3',{},_('Core Environment')),E('span',{class:'sfo-scope-label'},_('Global · all profiles')),coreDirty]),coreButton]),coreHost,coreMessage])]
  ];
  for(const [id,title,panel] of panels){
   const badge=E('span',{class:'sfo-tab-dirty',role:'img','aria-label':_('Unsaved changes'),title:_('Unsaved changes')},'●');badge.hidden=true;
   const tab=E('button',{type:'button',role:'tab',id:'sfo-tab-'+id,'aria-controls':'sfo-panel-'+id,'aria-selected':String(id==='profiles'),tabindex:id==='profiles'?'0':'-1',click:()=>showWorkspace(id),keydown:event=>{
    const index=workspaceTabs.findIndex(entry=>entry.id===id),key=event.key;
    const next=key==='Home'?0:key==='End'?workspaceTabs.length-1:key==='ArrowRight'?(index+1)%workspaceTabs.length:key==='ArrowLeft'?(index+workspaceTabs.length-1)%workspaceTabs.length:null;
    if(next!==null){event.preventDefault();showWorkspace(workspaceTabs[next].id,true);}
   }},[title,badge]);
   const item=E('li',{role:'presentation',class:id==='profiles'?'cbi-tab':'cbi-tab-disabled'},tab);tablist.appendChild(item);
   panel.setAttribute('id','sfo-panel-'+id);panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby','sfo-tab-'+id);panel.setAttribute('tabindex','0');panel.hidden=id!=='profiles';root.appendChild(panel);
   workspaceTabs.push({id,tab,item,panel,badge});
  }
  window.addEventListener('beforeunload',event=>{profileEditor?.capture();accessEditor?.capture();coreEditor?.capture();if(store.anyDirty()){event.preventDefault();event.returnValue='';}});
  poll.add(()=>getClientStatus().then(value=>{if(value.error)throw new Error(value.error);if(!busy){statusSnapshot={...statusSnapshot,...value};if(acceptNodeLabels(value.node_labels))profileEditor?.refresh();sync();}}).catch(()=>{runtimeState.textContent=_('Status unavailable');runtimeState.dataset.state='unknown';}),5);
  await buildCore();await buildAccess();await showProfile(selected);sync();return root;
 }
});
