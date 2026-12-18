/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require baseclass';
'require ui';
'require sfo.policy_draft as policyDraft';

// Transfer native policy fragments, without wrapping them in a SFO format.
// getRandomValues also works on ordinary HTTP router pages.
function newID() {
 return 'profile_' + Array.from(crypto.getRandomValues(new Uint8Array(16)), value=>value.toString(16).padStart(2,'0')).join('');
}
function references(policy) {
 const found = new Map();
 function walk(value, key, parent, path = []) {
  if (typeof value === 'string' && (['outbound','detour','download_detour'].includes(key) || key === 'final' && parent === 'route')) {
   if (!found.has(value)) found.set(value, []);
   found.get(value).push(path);
  } else if (Array.isArray(value)) value.forEach((entry, i) => walk(entry, key, parent, [...path, i]));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([child, entry]) => walk(entry, child, key, [...path, child]));
 }
 walk(policy);
 return found;
}
function parse(source) {
 if (new TextEncoder().encode(source).length > 512 * 1024) throw new Error(_('Policy files must be at most 512 KiB.'));
 const model = policyDraft.create(source);model.validate();return model.read();
}
function bind(policy, bindings, allowed) {
 const next = JSON.parse(JSON.stringify(policy)), targets = new Set(allowed);
 for (const [tag, paths] of references(next)) {
  const target = bindings[tag] ?? tag;
  if (!targets.has(target)) throw new Error(_('Select a local outbound for') + ': ' + tag);
  for (const path of paths) {
   if (path.some(key => ['__proto__','prototype','constructor'].includes(key))) throw new Error(_('Invalid field path.'));
   let parent = next;for (const key of path.slice(0, -1)) parent = parent[key];
   parent[path.at(-1)] = target;
  }
 }
 policyDraft.create(JSON.stringify(next), {outbounds:()=>allowed}).validate();
 return next;
}
function resources(policy) {
 const paths = [];
 for (const set of policy.route.rule_set || []) for (const key of ['path','initial_path']) if (set[key]) paths.push(set[key]);
 return [...new Set(paths)];
}
function openExport(policy, name, origin) {
 const source = JSON.stringify(policy, null, 2) + '\n';
 const textarea = E('textarea', {class:'cbi-input-textarea',rows:18,readonly:'','aria-label':_('Native JSON')}, source);
 ui.showModal(_('Export native policy'), [E('div',{class:'sfo-native-editor'},[
  E('p',{},_('Contains route, dns and optional http_clients only. Nodes, interception and runtime settings are not included.')),
  E('p',{},_('On another device, bind outbound tags and provide any referenced local resource files.')),textarea]),
  E('div',{class:'right sfo-policy-tools'},[E('button',{type:'button',class:'btn cbi-button',click:()=>{ui.hideModal();origin?.focus();}},_('Close')),
   E('a',{class:'btn cbi-button cbi-button-action',download:(name.replace(/[^\p{L}\p{N}_.-]/gu,'_')||'policy')+'.json',href:'data:application/json;charset=utf-8,'+encodeURIComponent(source)},_('Download JSON'))])], 'sfo-policy-modal');
}
function openImport({labels, defaults, existingNames, isCurrent, onImport, origin}) {
 let closed=false, candidate=null, reading=false, epoch=0;
 const cancel=()=>{closed=true;epoch++;ui.hideModal();origin?.focus();};
 const error=E('p',{class:'sfo-editor-error',role:'alert'});
 const name=E('input',{class:'cbi-input-text',type:'text',maxlength:160,value:_('Imported policy'),'aria-label':_('Profile name')});
 const source=E('textarea',{class:'cbi-input-textarea',rows:14,'aria-label':_('Native JSON'),placeholder:'{ "route": { … }, "dns": { … } }'});
 const main=E('select',{class:'cbi-input-select','aria-label':_('Proxy node or group')},[
  E('option',{value:'nil'},_('Not selected')),...Object.entries(labels).map(([id,label])=>E('option',{value:id},label))]);
 main.value=defaults.main_node || 'nil';
 const rows=E('div',{class:'sfo-import-bindings'}), summary=E('div'), selections=new Map();
 const allowed=['direct-out','main-out',...Object.keys(labels).map(id=>'cfg-'+id+'-out')];
 const invalidate=()=>{candidate=null;selections.clear();rows.replaceChildren();summary.replaceChildren();confirm.disabled=true;error.textContent='';};
 source.addEventListener('input',()=>{epoch++;reading=false;review.disabled=false;invalidate();});
 const file=E('input',{type:'file',accept:'.json,application/json','aria-label':_('Choose policy file'),change:async event=>{
  const current=++epoch;reading=false;review.disabled=false;invalidate();const selected=event.target.files?.[0];if(!selected)return;
  reading=true;review.disabled=true;
  try {if(selected.size>512*1024)throw new Error(_('Policy files must be at most 512 KiB.'));const text=await selected.text();if(closed||epoch!==current)return;source.value=text;}
  catch(failure){if(!closed&&epoch===current)error.textContent=failure.message;}
  finally{if(!closed&&epoch===current){reading=false;review.disabled=false;}}
 }});
 const review=E('button',{type:'button',class:'btn cbi-button',click:()=>{
  if(closed||reading||!isCurrent())return;
  invalidate();
  try {
   candidate=parse(source.value);
   for(const tag of references(candidate).keys()) {
    const select=E('select',{class:'cbi-input-select','aria-label':_('Bind outbound')+' '+tag},[
     E('option',{value:''},_('Select local outbound')),
     E('option',{value:'direct-out'},_('Direct')),
     E('option',{value:'main-out'},_('Selected proxy')),
     ...Object.entries(labels).map(([id,label])=>E('option',{value:'cfg-'+id+'-out'},label))]);
    select.value=allowed.includes(tag)?tag:'';selections.set(tag,select);
    rows.appendChild(E('label',{class:'sfo-import-binding'},[E('span',{},tag),select]));
   }
   const paths=resources(candidate);
   summary.appendChild(E('p',{},_('Review outbound bindings. Confirm creates an unsaved profile; the running service stays unchanged.')));
   if(paths.length)summary.appendChild(E('p',{},_('Local resource files are not included. Provide these paths on this device before applying:')+' '+paths.join(', ')));
   confirm.disabled=false;
  } catch(failure){candidate=null;error.textContent=failure.message;}
 }},_('Check and bind outbounds'));
 const confirm=E('button',{type:'button',class:'btn cbi-button cbi-button-action',disabled:'',click:async()=>{
  if(closed||!isCurrent()||!candidate)return;
  confirm.disabled=true;
  try {
   const label=name.value.trim();if(!label||label.length>160)throw new Error(_('A profile name is required.'));
   if(existingNames().includes(label))throw new Error(_('A profile with this name already exists.'));
   const mapped=bind(candidate,Object.fromEntries([...selections].map(([tag,select])=>[tag,select.value])),allowed);
   if([...references(mapped).keys()].includes('main-out')&&(!main.value||main.value==='nil'))throw new Error(_('Select a proxy node or group for this template.'));
   await onImport({...JSON.parse(JSON.stringify(defaults)),id:newID(),template:'custom',label,main_node:main.value,native:JSON.stringify(mapped)});
   closed=true;epoch++;ui.hideModal();
  } catch(failure){error.textContent=failure.message;confirm.disabled=false;}
 }},_('Create imported draft'));
 ui.showModal(_('Import native policy'),[E('div',{class:'sfo-native-editor sfo-policy-import'},[
  E('p',{},_('Import a native fragment containing route, dns and optional http_clients. Complete sing-box configurations must be reduced to these sections first.')),
  E('label',{},[_('Profile name'),name]),file,source,review,E('label',{},[_('Proxy node or group'),main]),rows,summary,error]),
  E('div',{class:'right'},[E('button',{type:'button',class:'btn cbi-button',click:cancel},_('Cancel')),confirm])], 'sfo-policy-modal');
}
return baseclass.extend({newID,references,parse,bind,resources,openExport,openImport});
