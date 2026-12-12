import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement,loadHomeproxy} from './support/luci-form.mjs';
import {loadPolicyTables,loadPolicyDraft} from './support/policy-ui.mjs';
import {loadNodeHelpers} from './support/node-view.mjs';
import {loadClientView,renderClientForm,uciFixture,Recorder} from './support/client-view.mjs';
const policy=()=>({route:{rules:[{domain:['example.test'],action:'route',outbound:'cfg-gone-out'}],final:'cfg-gone-out'},dns:{servers:[{type:'local',tag:'dns'}],rules:[],final:'dns'},http_clients:[{tag:'download',detour:'cfg-also_gone-out'}]});

test('tables, fallback and details flag missing outbound tags, including nested logical references',()=>{
 const tables=loadPolicyTables(),native=policy();native.route.rules[0]={type:'logical',mode:'or',rules:[{domain:['nested.test'],action:'route',outbound:'cfg-nested-out'}],action:'route',outbound:'direct-out'};
 assert.deepEqual(tables.missingOutbounds(native,{nested:'Known'}),['cfg-gone-out','cfg-also_gone-out']);
 const rendered=tables.render('routing_rule',native,{},()=>{});
 assert.ok(rendered.all().some(n=>(n.attributes.class||'').includes('hp-missing-node')));
 assert.ok(rendered.all().some(n=>n.text?.includes('Node is missing')||n.textContent?.includes('Node is missing')));
 const details=tables.details(native,{});assert.ok(details.all().some(n=>n.attributes.class==='hp-missing-node'));
 assert.deepEqual(tables.missingOutbounds({route:{rules:[{domain:['cfg-text-out']}],final:'direct-out'}},{}),[]);
});

test('inactive draft validation permits missing node IDs and keeps internal tag validation strict',()=>{
 const draft=loadPolicyDraft(),native=policy();
 assert.doesNotThrow(()=>draft.validate(native,{allowDangling:true,outbounds:()=>['direct-out','main-out']}));
 assert.throws(()=>draft.validate(native,{allowDangling:false,outbounds:()=>['direct-out','main-out']}),/Missing outbound/);
 native.http_clients[0].detour=['cfg-gone-out'];assert.throws(()=>draft.validate(native,{allowDangling:true,outbounds:()=>['direct-out','main-out']}),/Missing outbound/);
 native.http_clients[0].detour='direct-out';native.route.rules[0].rule_set='missing-set';assert.throws(()=>draft.validate(native,{allowDangling:true}),/Missing reference/);
});

test('inactive deletion confirmation lists affected profiles and never removes before confirmation',async()=>{
 let modal,removed=0;
 const sections=[{'.name':'config',active_policy:'profile_active'},{'.name':'profile_other','.type':'policy_profile',label:'Travel',main_node:'gone'}];
 const {confirmInactiveRemoval}=loadNodeHelpers({E:createElement,ui:{showModal(title,nodes){modal=nodes;},hideModal(){}}});
 confirmInactiveRemoval(sections,['gone'],()=>{removed++;});assert.equal(removed,0);assert.ok(modal.flatMap(n=>n.all()).some(n=>n.text?.includes('Travel')));
 const button=modal.flatMap(n=>[n,...n.all()]).find(n=>n.tag==='button'&&n.children.some(c=>c.text==='Delete'));
 await button.attributes.click();assert.equal(removed,1);
});

test('profile UI preserves and highlights dangling main node and native outbound choices',async()=>{
 const native=JSON.stringify(policy()),activeNative=JSON.stringify({route:{rules:[],final:'direct-out'},dns:{servers:[{type:'local',tag:'dns'}],final:'dns'}});
 const catalog={profiles:[{id:'profile_active',label:'Active',template:'custom',main_node:'nil',sniff:'1',native:activeNative},{id:'profile_other',label:'Travel',template:'custom',main_node:'gone',sniff:'1',native}],active:'profile_active',running:{client:false},core:{proxy_mode:'redirect',tcpip_stack:'system'},control:{},revisions:{}};
 const uci=uciFixture([]),{hp}=loadHomeproxy({uci});let modal;
 const view=loadClientView({uci,hp,features:{},catalog,uiOverrides:{showModal(title,nodes){modal=nodes;}}});const map=await renderClientForm(view,'homeproxy'),root=map.rendered;
 const picker=root.all().find(n=>n.tag==='select'&&n.attributes['aria-label']==='Profile to view or edit');picker.value='profile_other';await picker.attributes.change();
 const current=Recorder.instances.filter(n=>n.hpRole==='profile').at(-1);assert.equal(current.values.profile.main_node,'gone');assert.ok(current.find('main_node').keylist.includes('gone'));
 const warning=root.all().find(n=>n.attributes.role==='alert'&&n.attributes.class==='hp-missing-node');assert.equal(warning.hidden,false);assert.match(warning.textContent,/rebind required/);
 const edit=current.root.all().find(n=>n.tag==='button'&&n.children.some(c=>c.text==='Edit'));await edit.attributes.click({currentTarget:edit});
 const fields=Recorder.instances.filter(n=>n.vallist?.some(v=>typeof v==='string'&&v.includes('Node is missing')));assert.ok(fields.length);assert.ok(fields.some(field=>field.renderFrame().attributes.class?.includes('hp-missing-node')||field.renderFrame().classList.contains('hp-missing-node')));
});

test('inactive draft still rejects a DNS resolver cycle through an HTTP client',()=>{
 const native=policy();native.dns.servers=[{type:'https',tag:'dns',server:'dns.test',http_client:'c'}];native.http_clients=[{tag:'c',domain_resolver:{server:'dns'}}];
 assert.throws(()=>loadPolicyDraft().validate(native,{allowDangling:true}),/DNS resolver cycle/);
});
