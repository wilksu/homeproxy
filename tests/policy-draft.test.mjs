import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPolicyDraft,loadPolicyEditor } from './support/policy-ui.mjs';
import { loadSfo } from './support/luci-form.mjs';
import { loadClientView,renderClientForm,uciFixture } from './support/client-view.mjs';
const draft = loadPolicyDraft(), editor = loadPolicyEditor();
const baseline = () => ({route:{final:'main-out',default_domain_resolver:{server:'a',strategy:'prefer_ipv4'},rules:[{type:'logical',mode:'or',rules:[{domain:['a.test'],future:false},{rule_set:['set-a']}],action:'route',outbound:'main-out',future:{v:0}}],rule_set:[{type:'remote',tag:'set-a',format:'binary',url:'https://example.test/set-a.srs',http_client:'download'}]},dns:{final:'a',reverse_mapping:false,cache_capacity:0,servers:[{type:'udp',tag:'a',server:'223.5.5.5'},{type:'tls',tag:'b',server:'dns.test',domain_resolver:{server:'a',strategy:'ipv4_only'},tls:{enabled:true,server_name:'dns.test',future:{v:0}}}],rules:[{type:'logical',mode:'and',rules:[{rule_set:'set-a'}],action:'route',server:'a'}]},http_clients:[{tag:'download',detour:'main-out',domain_resolver:'a',future:{v:false}}]});
const model = (policy=baseline(), options={}) => draft.create(JSON.stringify(policy,null,2),options);

test('editing one field preserves nested matchers, unknown fields, false, zero and exact no-op source', () => {
 const source=JSON.stringify(baseline(),null,2), m=draft.create(source), before=m.read();
 m.edit('routing_rule',0,[]); assert.equal(m.dirty(),false); assert.equal(m.serialize(),source);
 m.edit('routing_rule',0,[{path:['outbound'],value:'direct-out'}]);
 const expected=structuredClone(before); expected.route.rules[0].outbound='direct-out';
 assert.deepEqual(m.read(),expected); assert.equal(m.dirty(),true);
 m.edit('dns_server',1,[{path:['tls','server_name'],remove:true}]);
 assert.deepEqual(m.read().dns.servers[1].tls,{enabled:true,future:{v:0}});
 const external=m.read();external.http_clients=[];assert.equal(m.read().http_clients.length,1);
 m.reset();assert.deepEqual(m.read(),before);assert.equal(m.dirty(),false);
});
test('tag renames update only known references, including nested rules and resolver objects', () => {
 const m=model();m.edit('dns_server',0,[{path:['tag'],value:'renamed'}]);
 const p=m.read();assert.equal(p.dns.final,'renamed');assert.equal(p.route.default_domain_resolver.server,'renamed');assert.equal(p.dns.servers[1].domain_resolver.server,'renamed');assert.equal(p.dns.rules[0].server,'renamed');assert.equal(p.http_clients[0].domain_resolver,'renamed');
 m.edit('ruleset',0,[{path:['tag'],value:'new-set'}]);const n=m.read();
 assert.deepEqual(n.route.rules[0].rules[1].rule_set,['new-set']);assert.equal(n.dns.rules[0].rules[0].rule_set,'new-set');assert.equal(n.route.rule_set[0].url,'https://example.test/set-a.srs');
});
test('referenced deletion, duplicate tags, opaque references and node references fail atomically', () => {
 for (const [kind,index] of [['dns_server',0],['ruleset',0]]) {
  const m=model(),before=m.serialize();assert.throws(()=>m.remove(kind,index),/still referenced/);assert.equal(m.serialize(),before);
 }
 const duplicate=model();assert.throws(()=>duplicate.edit('dns_server',1,[{path:['tag'],value:'a'}]),/Duplicate/);assert.equal(duplicate.dirty(),false);
 const p=baseline();p.route.future_resolver='a';const opaque=model(p);assert.throws(()=>opaque.edit('dns_server',0,[{path:['tag'],value:'new'}]),/advanced/);assert.equal(opaque.dirty(),false);
 const node=model(baseline(),{externalDNS:()=>[{name:'Proxy',resolver:'a'}]});assert.throws(()=>node.edit('dns_server',0,[{path:['tag'],value:'new'}]),/Proxy/);assert.equal(node.dirty(),false);
});
test('add, move and remove preserve array order and complete native row objects', () => {
 const m=model();const row={action:'reject',domain:['b.test'],future:{v:0}};m.add('routing_rule',row);m.move('routing_rule',1,-1);assert.deepEqual(m.read().route.rules[0],row);
 m.move('routing_rule',0,-1);assert.deepEqual(m.read().route.rules[0],row);m.remove('routing_rule',0);assert.deepEqual(m.read(),baseline());assert.equal(m.dirty(),false);
 m.add('dns_server',{type:'local',tag:'unused',future_reference:'unused'});m.remove('dns_server',2);assert.equal(m.dirty(),false);
});
test('missing references, HTTP clients, invalid required fields and DNS cycles are rejected without edits', () => {
 const cases=[m=>m.settings([{path:['dns','final'],value:'missing'}]),m=>m.edit('ruleset',0,[{path:['http_client'],value:'missing'}]),m=>m.add('dns_server',{type:'udp',tag:'x'}),m=>m.add('ruleset',{type:'remote',tag:'x',url:'file:///bad'}),m=>m.edit('dns_server',0,[{path:['domain_resolver'],value:'b'}]),m=>m.add('routing_rule',{action:'route'})];
 for(const operation of cases){const m=model();assert.throws(()=>operation(m));assert.equal(m.dirty(),false);}
});
test('flat form adapters generate patches only for changed fields and preserve original scalar forms', () => {
 const original={domain:'a.test',invert:false,future:0};const fields=[{path:['domain'],type:'list'},{path:['invert'],type:'boolean'},{path:['action'],type:'choice',defaultValue:'route'}];
 const initial=fields.map(f=>editor.encode(f,draft.get(original,f.path)));
 assert.deepEqual(editor.changes(fields,initial,initial,original),[]);
 const values=structuredClone(initial);values[0]=['b.test'];const ops=editor.changes(fields,values,initial,original);
 assert.deepEqual(draft.patch(original,ops),{domain:'b.test',invert:false,future:0});
 values[1]='';const changed=draft.patch(original,editor.changes(fields,values,initial,original));assert.equal(Object.hasOwn(changed,'invert'),false);assert.equal(changed.future,0);
 const native=baseline();editor.descriptors('dns_settings',native,native,{});assert.deepEqual(native,baseline());
});
test('draft model remains detached until successful profile RPC and remains editable after save failure', async()=>{
 const original=JSON.stringify(baseline());
 const uci=uciFixture([{'.name':'config','.type':'sfo',active_policy:'profile_custom'},{'.name':'profile_custom','.type':'policy_profile',template:'custom',native:original}]);
 const {sfo}=loadSfo({uci});let context,saves=0;
 const view=loadClientView({uci,sfo,features:{},editor:{open:async value=>{context=value;}},update:async request=>{
  saves++;if(saves===1)return {error:'save failed'};
  return {profiles:[request.profile],active:request.profile.id,revision:'revision2',core:{},control:{},enabled:true,running:{client:true}};
 }});
 const map=await renderClientForm(view,'sfo');
 const panel=map.root;
 const button=panel.all().find(n=>n.tag==='button'&&n.children.some(t=>t.text==='Edit'));await button.attributes.click({currentTarget:button});
 context.model.edit('routing_rule',0,[{path:['outbound'],value:'direct-out'}]);context.onCommit();
 assert.equal(uci.get('sfo','profile_custom','native'),original);
 const save=map.rendered.all().find(n=>n.tag==='button'&&n.textContent==='Save current profile');
 assert.ok(save);await save.attributes.click();assert.equal(context.model.dirty(),true);
 context.model.settings([{path:['dns','cache_capacity'],value:128}]);context.onCommit();
 await save.attributes.click();assert.equal(context.model.dirty(),false);
 assert.equal(uci.get('sfo','profile_custom','native'),original,'profile RPC owns persistence; generic UCI is untouched');
 context.model.settings([{path:['dns','cache_capacity'],value:256}]);context.onCommit();await save.attributes.click();assert.equal(context.model.dirty(),false,'editing remains wired after successful save');
});
test('JSONMap modals render empty rule-set choices, cancel without edits and confirm into memory only', async () => {
 const {createElement}=await import('./support/luci-form.mjs');
 let modal,fields,hidden=0;
 const multi={}, dynamic={}, value={}, choice={};
 class JSONMap {
  constructor(data){this.data=data;this.fields=[];fields=this.fields;}
  section(){return {option:(widget,key,title)=>{
   const field={widget,key,title,keylist:[],value(k){this.keylist.push(k);},formvalue:()=>this.data.edit[key]};this.fields.push(field);return field;
  }};}
  render(){for(const field of this.fields)if(field.widget===multi)assert.ok(field.keylist.length,'LuCI Dropdown requires a choice map');return Promise.resolve(createElement('div'));}
  checkDepends(){} parse(){return Promise.resolve();}
 }
 const ui={showModal(_title,nodes){modal=createElement('div',{},nodes);},hideModal(){hidden++;}};
 const edit=loadPolicyEditor({form:{JSONMap,NamedSection:{},MultiValue:multi,DynamicList:dynamic,Value:value},sfo:{CBILazyListValue:choice},ui});
 const p=baseline();p.route.rules=[];p.route.rule_set=[];p.dns.rules=[];
 const m=model(p),source=m.serialize(),context={kind:'routing_rule',model:m,isCustom:()=>true,onCommit(){}};
 const button=name=>modal.all().find(n=>n.tag==='button'&&n.children.some(c=>c.text===name));
 await edit.open(context);button('Cancel').attributes.click();assert.equal(hidden,1);assert.equal(m.serialize(),source);
 await edit.open(context);
 fields.find(f=>f.title==='Outbound').formvalue=()=> 'direct-out';fields.find(f=>f.title==='Domain').formvalue=()=> ['modal.test'];
 await button('Confirm').attributes.click();assert.equal(hidden,2);assert.equal(m.dirty(),true);assert.deepEqual(m.read().route.rules,[{action:'route',outbound:'direct-out',domain:['modal.test']}]);
});
test('ruleset download outbound manages simple 1.14 http_clients and preserves custom clients', async () => {
 const empty = { route: { final: 'direct-out', rules: [], rule_set: [] }, dns: { final: 'd', servers: [{ type: 'local', tag: 'd' }], rules: [] } };
 const m = model(empty);
 m.add('ruleset', { type: 'remote', tag: 'set-1', format: 'binary', url: 'https://example.test/1.srs' }, { downloadOutbound: 'main-out' });
 m.add('ruleset', { type: 'remote', tag: 'set-2', format: 'binary', url: 'https://example.test/2.srs' }, { downloadOutbound: 'main-out' });
 let p = m.read();
 assert.deepEqual(p.http_clients, [{ tag: 'http-main-out', detour: 'main-out' }]);
 assert.equal(p.route.rule_set[0].http_client, 'http-main-out');
 assert.equal(p.route.rule_set[1].http_client, 'http-main-out');
 assert.equal('download_detour' in p.route.rule_set[0], false);

 // Moving set-1 keeps http-main-out while set-2 still uses it; switching both prunes unused simple clients.
 m.edit('ruleset', 0, [], { downloadOutbound: 'direct-out' });
 p = m.read();
 assert.equal(p.http_clients.length, 2);
 m.edit('ruleset', 1, [{ path: ['type'], value: 'local' }, { path: ['url'], remove: true }, { path: ['path'], value: '/etc/sfo/a.srs' }]);
 p = m.read();
 assert.equal(p.route.rule_set[1].http_client, undefined);
 assert.deepEqual(p.http_clients, [{ tag: 'http-direct-out', detour: 'direct-out' }]);
 m.remove('ruleset', 0);
 assert.equal(m.read().http_clients, undefined);

 // Custom http_clients (extra fields) are never pruned and are preserved when left unchanged.
 const adv = model();
 assert.equal(draft.downloadOutbound(adv.read(), adv.read().route.rule_set[0]), 'client:download');
 adv.edit('ruleset', 0, [{ path: ['url'], value: 'https://example.test/new.srs' }]);
 assert.deepEqual(adv.read().http_clients, baseline().http_clients);
 adv.edit('ruleset', 0, [], { downloadOutbound: 'direct-out' });
 assert.equal(adv.read().http_clients.length, 2);
 assert.equal(adv.read().http_clients[0].tag, 'download');
});
test('resolver strategy patches preserve 1.14 scalar and object forms across DNS server and settings', () => {
 assert.deepEqual(draft.buildResolverPatch(['domain_resolver'], 'a', 'a', ''), []);
 assert.deepEqual(draft.buildResolverPatch(['domain_resolver'], 'a', 'a', 'ipv4_only'), [{ path: ['domain_resolver'], value: { server: 'a', strategy: 'ipv4_only' } }]);
 assert.deepEqual(draft.buildResolverPatch(['domain_resolver'], { server: 'a', strategy: 'ipv4_only' }, 'a', ''), [{ path: ['domain_resolver'], value: 'a' }]);
 assert.deepEqual(draft.buildResolverPatch(['domain_resolver'], { server: 'a', strategy: 'ipv4_only', rewrite_ttl: 60 }, 'a', ''), [{ path: ['domain_resolver'], value: { server: 'a', rewrite_ttl: 60 } }]);
 assert.deepEqual(draft.buildResolverPatch(['domain_resolver'], { server: 'a', strategy: 'ipv4_only' }, '', 'ipv4_only'), [{ path: ['domain_resolver'], remove: true }]);

 const native = baseline();
 const serverFields = editor.descriptors('dns_server', native.dns.servers[1], native, {});
 assert.ok(serverFields.some(f => f.virtual === 'resolverServer'));
 assert.ok(serverFields.some(f => f.virtual === 'resolverStrategy'));
 const ruleFields = editor.descriptors('dns_rule', native.dns.rules[0], native, {});
 assert.ok(ruleFields.some(f => f.path?.join('.') === 'strategy'));
 const settingsFields = editor.descriptors('dns_settings', native, native, {});
 assert.equal(settingsFields.some(f => f.path?.join('.') === 'dns.independent_cache'), false, 'deprecated 1.14 field removed from editor');
 assert.ok(settingsFields.some(f => f.path?.join('.') === 'dns.optimistic'));
});
