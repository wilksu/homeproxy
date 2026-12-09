import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from './support/luci-form.mjs';
import { loadPolicyDraft, loadPolicyEditor, loadPolicyUI, loadPolicyTables } from './support/policy-ui.mjs';
const draft = loadPolicyDraft();
const baseline = () => ({route:{final:'direct-out',default_domain_resolver:'a',rules:[{type:'logical',mode:'or',rules:[{domain:['a.test'],future:false},{type:'logical',mode:'and',rules:[{port:443},{network:'tcp'}]}],action:'route',outbound:'direct-out',future:{zero:0}}],rule_set:[]},dns:{final:'a',servers:[{type:'udp',tag:'a',server:'223.5.5.5'}],rules:[],reverse_mapping:false,cache_capacity:0},http_clients:[{tag:'download',detour:'direct-out',future:{zero:0,flag:false}}]});
function dialogHarness() {
 let modal;
 const connect = (node, connected) => {node.isConnected=connected;for(const child of node.children)connect(child,connected);};
 const ui = {showModal(title,nodes){if(modal)connect(modal,false);modal=createElement('div',{},[createElement('h4',{},title),...nodes]);connect(modal,true);},hideModal(){connect(modal,false);}};
 const editor=loadPolicyEditor({ui});
 return {editor,get modal(){return modal;},button(name){return modal.all().find(n=>n.tag==='button'&&n.children.some(c=>c.text===name));},textarea(){return modal.all().find(n=>n.tag==='textarea');},text(){return modal.all().map(n=>n.text||n.textContent||'').join(' ');}};
}
test('whole native replacements and single-row replacements preserve all advanced fields atomically', () => {
 const p=baseline(),m=draft.create(JSON.stringify(p,null,2)),source=m.serialize();
 m.replace(p);assert.equal(m.serialize(),source);
 const row=structuredClone(p.route.rules[0]);row.rules[1].rules.push({ip_is_private:false,future:0});m.checkRow('routing_rule',0,row);assert.equal(m.dirty(),false);
 m.replaceRow('routing_rule',0,row);const expected=structuredClone(p);expected.route.rules[0]=row;assert.deepEqual(m.read(),expected);
 const invalid=structuredClone(expected);invalid.dns.final='missing';assert.throws(()=>m.replace(invalid),/Missing reference/);assert.deepEqual(m.read(),expected);
 const next=structuredClone(expected);next.http_clients.push({tag:'extra',detour:'direct-out',future:false});m.replace(next);next.http_clients=[];assert.equal(m.read().http_clients.length,2);
 m.reset();assert.equal(m.serialize(),source);
});
test('preset import undo restores the complete prior draft and is cleared only on successful save or reset', () => {
 const m=draft.create(JSON.stringify(baseline()));m.edit('routing_rule',0,[{path:['outbound'],value:'main-out'}]);const before=m.read();
 const preset=baseline();preset.route.rules=[];delete preset.http_clients;
 m.importPreset(preset);assert.equal(m.hasImportUndo(),true);assert.equal(m.changedSinceImport(),false);
 m.settings([{path:['dns','cache_capacity'],value:128}]);assert.equal(m.changedSinceImport(),true);
 m.undoImport();assert.deepEqual(m.read(),before);assert.equal(m.hasImportUndo(),false);
 m.importPreset(preset);m.markSaved();assert.equal(m.hasImportUndo(),false);assert.equal(m.dirty(),false);
 m.importPreset(before);m.reset();assert.equal(m.hasImportUndo(),false);assert.deepEqual(m.read(),preset);
});
test('invalid complete replacements cannot break node DNS references or malformed nested rule shapes', () => {
 const m=draft.create(JSON.stringify(baseline()),{externalDNS:()=>[{name:'Node A',resolver:'a'}]});
 const bad=baseline();bad.dns.servers=[{type:'local',tag:'b'}];bad.dns.final='b';bad.route.default_domain_resolver='b';
 assert.throws(()=>m.replace(bad),/Missing node DNS resolver/);assert.equal(m.dirty(),false);
 for(const rules of [[null],['bad'],[{type:'logical',mode:'or',rules:[null]}],[{type:'logical',mode:'or',rules:{}}]]){
  const p=baseline();p.route.rules=rules;assert.notEqual(loadPolicyUI().validate('',JSON.stringify(p)),true);
 }
});
test('native text buffers check syntax and references without mutating drafts; cancel and stale confirmation are safe', () => {
 const h=dialogHarness(),m=draft.create(JSON.stringify(baseline()));let current=true;
 const context={title:'Native',source:m.serialize(),check:p=>m.check(p),commit:p=>m.replace(p),isCurrent:()=>current};
 h.editor.openJSON(context);h.textarea().value='{';h.button('Confirm').attributes.click();assert.equal(m.dirty(),false);assert.equal(h.modal.isConnected,true);
 const bad=baseline();bad.dns.final='missing';h.textarea().value=JSON.stringify(bad);h.button('Confirm').attributes.click();assert.equal(m.dirty(),false);
 const changed=baseline();changed.dns.cache_capacity=256;h.textarea().value=JSON.stringify(changed);h.button('Cancel').attributes.click();assert.equal(m.dirty(),false);
 h.editor.openJSON(context);h.textarea().value=JSON.stringify(changed);current=false;h.button('Confirm').attributes.click();assert.equal(m.dirty(),false);assert.match(h.text(),/policy changed/);
 current=true;h.button('Format JSON').attributes.click();h.button('Confirm').attributes.click();assert.deepEqual(m.read(),changed);assert.equal(h.modal.isConnected,false);
 h.editor.openJSON({...context,readonly:true});assert.equal(h.button('Confirm'),undefined);assert.equal(h.textarea().attributes.readonly,'');
});
test('preset previews use the supplied unsaved DNS parameters and require explicit confirmation before replacing drafts', async () => {
 const h=dialogHarness(),m=draft.create(JSON.stringify(baseline()));const before=m.read(),calls=[];let committed=0;
 const preset=baseline();preset.route.rules=[];
 const context={model:m,labels:{},profileNames:{bypass_mainland_china:'Bypass',custom:'Custom'},parameters:()=>({dns_server:'8.8.8.8',china_dns_server:'119.29.29.29'}),getPreset:async(...args)=>{calls.push(args);return {policy:preset};},isCustom:()=>true,onCommit:()=>committed++,snapshot:before};
 h.editor.openOperations(context);await h.button('Import preset').attributes.click();assert.deepEqual(calls[0],['bypass_mainland_china',{dns_server:'8.8.8.8',china_dns_server:'119.29.29.29'}]);assert.deepEqual(m.read(),before);
 h.button('Cancel').attributes.click();assert.deepEqual(m.read(),before);
 h.editor.openOperations(context);await h.button('Import preset').attributes.click();h.button('Replace draft').attributes.click();assert.deepEqual(m.read(),preset);assert.equal(committed,1);
 m.settings([{path:['dns','cache_capacity'],value:128}]);h.editor.openOperations(context);h.button('Undo preset import').attributes.click();assert.match(h.text(),/discards edits made after/);h.button('Cancel').attributes.click();assert.equal(m.read().dns.cache_capacity,128);
 h.editor.openOperations(context);h.button('Undo preset import').attributes.click();h.button('Confirm').attributes.click();assert.deepEqual(m.read(),before);assert.equal(committed,2);
});
test('closed and stale preset previews cannot reopen dialogs or modify policy', async () => {
 for(const close of [true,false]){
  const h=dialogHarness(),m=draft.create(JSON.stringify(baseline()));let resolve;
  const context={model:m,labels:{},profileNames:{bypass_mainland_china:'Bypass'},parameters:()=>({}),getPreset:()=>new Promise(done=>resolve=done),isCustom:()=>true,onCommit(){},snapshot:m.read()};
  h.editor.openOperations(context);const pending=h.button('Import preset').attributes.click();
  if(close)h.button('Close').attributes.click();else m.settings([{path:['dns','cache_capacity'],value:128}]);
  resolve({policy:baseline()});await pending;
  assert.equal(h.button('Replace draft'),undefined);assert.equal(m.hasImportUndo(),false);
 }
});
test('native detail lists have item headings, separate global settings, and compact accessible sort controls', () => {
 const tables=loadPolicyTables(),p=baseline();p.dns.servers.push({type:'local',tag:'b'});
 const before=JSON.stringify(p),view=tables.details(p),text=view.all().map(n=>n.text||'').join(' ');
 assert.match(text,/DNS server · a/);assert.match(text,/DNS server · b/);assert.match(text,/Global DNS settings/);assert.equal(JSON.stringify(p),before);
 const row=tables.render('routing_rule',p,{},()=>{},{edit(){},remove(){},move(){}});
 const up=row.all().find(n=>n.attributes['aria-label']==='Move up');assert.equal(up.children[0].text,'↑');assert.equal(up.attributes.disabled,'');
});
