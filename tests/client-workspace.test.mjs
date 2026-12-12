import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHomeproxy } from './support/luci-form.mjs';
import { loadClientView, renderClientForm, uciFixture, Recorder } from './support/client-view.mjs';

async function workspace({ hosts = {}, service } = {}) {
 const uci = uciFixture([{ '.name': 'config', '.type': 'homeproxy' }]);
 const { hp } = loadHomeproxy({ uci });
 const view = loadClientView({ hp, uci, service, features: { version: '1.14.0', hp_has_tproxy: true, hp_has_tun: true, hp_has_ip_full: true, with_gvisor: true } });
 const map = await renderClientForm(view, 'homeproxy', hosts, {}, { homeproxy: { instances: { 'sing-box-c': { running: true } } } });
 return { map, view };
}

test('profile core fields stay in Basic Settings while access has its own map and dependencies',async()=>{
 const {map}=await workspace();
 assert.deepEqual(map.children[0].tab_names,['basic','routing_rule','dns','dns_server','dns_rule','ruleset']);
 for(const key of ['proxy_mode','ipv6_support','sniff','log_level','bind_interface','tcpip_stack','udp_timeout'])assert.equal(map.find(key).tabName,'basic',key);
 const access=map.access;
 assert.deepEqual(access.children[0].tab_names,['interface','sources','destinations']);
 assert.equal(access.find('bind_interface'),null);
 assert.equal(map.find('listen_interfaces'),null);
 assert.deepEqual(access.find('lan_proxy_ipv6_ips').deps,[{'hp_access.control.lan_proxy_mode':'listed_only'}]);
 assert.ok(map.find('udp_timeout').deps.every(dep=>Object.hasOwn(dep,'hp_profile.profile.proxy_mode')));
 assert.equal(map.find('native'),null);
});

test('host hints provide names for both address families and MACs without restricting CIDR entry', async () => {
 const { map } = await workspace({ hosts: { 'AA:BB:CC:DD:EE:FF': { name: 'Laptop', ipaddrs: ['192.168.1.7'], ip6addrs: ['fd00::7'] } } });
 for (const prefix of ['lan_proxy','lan_direct']) {
  for (const [suffix, value] of [['ipv4_ips','192.168.1.7'], ['ipv6_ips','fd00::7'], ['mac_addrs','AA:BB:CC:DD:EE:FF']]) {
   const field = map.access.find(prefix + '_' + suffix);
   assert.match(field.vallist[field.keylist.indexOf(value)], /Laptop/);
  }
 }
 assert.equal(map.access.find('lan_proxy_ipv4_ips').datatype, 'or(ip4addr,cidr4)');
 assert.equal(map.access.find('lan_proxy_ipv6_ips').datatype, 'or(ip6addr,cidr6)');
 assert.equal(map.find('dns_server'),null);
 assert.equal(map.find('china_dns_server'),null);
 assert.ok(map.find('_dns_hint'));
 assert.notEqual(map.find('udp_mapping').vallist[0], 'endpoint_independent');
});

test('status follows the client instance and treats an RPC failure as unknown', async () => {
 let response = { homeproxy: { instances: { 'sing-box-s': { running: true } } } };
 const { map, view } = await workspace({ service: () => response instanceof Error ? Promise.reject(response) : Promise.resolve(response) });
 const status = map.rendered.all().find(node => node.attributes.id === 'service_status');
 assert.equal(status.dataset.state, 'running');
 assert.equal(view.pollCallbacks.length, 1);
 assert.equal(view.pollCallbacks[0].interval, 5);
 await view.pollCallbacks[0].callback();
 assert.equal(status.dataset.state, 'stopped', 'a running server must not imply a running client');
 response = new Error('RPC unavailable');
 await view.pollCallbacks[0].callback();
 assert.equal(status.dataset.state, 'unknown');
});


test('saving presentation fields does not rebuild preview or toolbar references', async () => {
 const { map } = await workspace();
 for (const name of ['_policy_routing_rule', '_policy_dns', '_policy_dns_server', '_policy_dns_rule', '_policy_ruleset']) {
  const field = map.find(name);
  field.cfgvalue = () => { throw new Error('Presentation was rebuilt during save: ' + name); };
  await field.parse('config');
 }
});


test('deleting the viewed inactive profile returns to the active profile and releases busy state',async()=>{
 const native=JSON.stringify({route:{final:'direct-out',rules:[],rule_set:[]},dns:{final:'dns',servers:[{type:'local',tag:'dns'}],rules:[]}});
 const core={proxy_mode:'redirect',tcpip_stack:'system'};
 const profiles=['active','other'].map(name=>({id:'profile_'+name,label:name,template:'custom',core:{...core},native}));
 const catalog={profiles,active:'profile_active',revision:'v1',control:{},running:{client:true},enabled:true};
 const uci=uciFixture([{'.name':'config','.type':'homeproxy'}]),{hp}=loadHomeproxy({uci});let modal,deleted=false;
 const view=loadClientView({uci,hp,features:{},catalog,uiOverrides:{showModal(title,nodes){modal=nodes;}},update:async request=>{assert.equal(request.operation,'delete_profile');deleted=true;return {...catalog,profiles:[profiles[0]],revision:'v2'};}});
 const map=await renderClientForm(view,'homeproxy'),root=map.rendered;
 const picker=root.all().find(node=>node.tag==='select'&&node.attributes['aria-label']==='Profile to view or edit');picker.value='profile_other';await picker.attributes.change();
 const deleteButton=root.all().find(node=>node.tag==='button'&&node.children.some(c=>c.text==='Delete'));deleteButton.attributes.click();
 const confirm=modal.at(-1).children.find(node=>node.tag==='button'&&node.children.some(c=>c.text==='Delete'));await confirm.attributes.click();
 assert.equal(deleted,true);assert.equal(root.inert,false);assert.equal(picker.disabled,false);
 assert.equal(root.all().some(node=>node.tag==='h3'&&node.children.some(c=>c.text==='active')),true);
});


test('presets allow bindings and runtime fields but expose no native rule editor',async()=>{
 const {map}=await workspace();
 assert.equal(map.readonly,false);
 for(const key of ['main_node','proxy_mode','ipv6_support','bind_interface','sniff','log_level','tcpip_stack','udp_mapping','udp_timeout'])assert.equal(map.find(key).readonly,false,key);
 assert.equal(map.find('label').readonly,true);
 assert.equal(map.access.readonly,false);
 const buttons=map.rendered.all().filter(n=>n.tag==='button');
 assert.equal(buttons.find(n=>n.textContent==='Save profile').hidden,false);
 assert.equal(buttons.find(n=>n.children.some(c=>c.text==='Delete')).hidden,true);
 assert.equal(buttons.some(n=>n.children.some(c=>c.text==='Policy operations')),false);
 assert.equal(buttons.some(n=>n.children.some(c=>c.text==='Reset DNS addresses')),true);
 const input=map.find('log_level');input.formvalue=()=> 'error';
 const root=map.rendered;map.root.listeners.input[0]({target:{closest:()=>null}});
 assert.equal(root.all().find(n=>n.textContent==='Save and activate').disabled,false);
});

test('preset DNS modals change only one draft address, Cancel is inert, and reset preserves runtime and node bindings',async()=>{
 let modal,saved=[];
 const core={proxy_mode:'redirect',log_level:'error',sniff:'0'},p={id:'preset_global',label:'Global proxy',template:'global',main_node:'node1',dns_server:'8.8.8.8',china_dns_server:'119.29.29.29',core,native:null};
 const catalog={profiles:[p],active:p.id,revision:'v1',control:{proxy_self:'0'},running:{client:false},enabled:false};
 const uci=uciFixture([{'.name':'node1','.type':'node',type:'socks',label:'Proxy'}]),{hp}=loadHomeproxy({uci});
 const view=loadClientView({uci,hp,features:{},catalog,preview:async(_profile,params)=>({policy:{route:{final:'main-out',rules:[],rule_set:[]},dns:{final:'default-dns',servers:[{type:'udp',tag:'default-dns',server:params.china_dns_server,detour:'direct-out'},{type:'udp',tag:'proxy-dns',server:params.dns_server,detour:'main-out'}],rules:[]}}}),
  update:async request=>{saved.push(request);return {...catalog,profiles:[request.profile],revision:'v2'};},uiOverrides:{showModal(_title,nodes){modal=nodes;}}});
 const map=await renderClientForm(view,'homeproxy');await Promise.resolve();
 const buttons=(nodes,label)=>nodes.flatMap(n=>[n,...n.all()]).filter(n=>n.tag==='button'&&(n.textContent===label||n.children.some(c=>c.text===label)));
 const edits=buttons([map.rendered],'Edit');assert.equal(edits.length,2,'only the two DNS rows have editable policy controls');
 await edits[1].attributes.click({currentTarget:edits[1]});
 let dns=Recorder.instances.findLast(n=>n.values?.dns);dns.values.dns.address='1.0.0.1';buttons(modal,'Cancel')[0].attributes.click();assert.equal(saved.length,0);
 await edits[1].attributes.click({currentTarget:edits[1]});dns=Recorder.instances.findLast(n=>n.values?.dns);dns.values.dns.address='1.0.0.1';await buttons(modal,'Confirm')[0].attributes.click();assert.equal(saved.length,0);
 await buttons([map.rendered],'Save profile')[0].attributes.click();
 assert.equal(saved[0].profile.dns_server,'1.0.0.1');assert.equal(saved[0].profile.china_dns_server,p.china_dns_server);assert.equal(saved[0].profile.native,null);assert.deepEqual(saved[0].profile.core,core);
 buttons([map.rendered],'Reset DNS addresses')[0].attributes.click();buttons(modal,'Reset draft')[0].attributes.click();assert.equal(saved.length,1);
 await buttons([map.rendered],'Save profile')[0].attributes.click();
 assert.equal(saved[1].profile.dns_server,'https://1.1.1.1/dns-query');assert.equal(saved[1].profile.china_dns_server,'223.5.5.5');assert.deepEqual(saved[1].profile.core,core);assert.equal(saved[1].profile.main_node,'node1');
});

test('power is an immediate two-state button, and failed requests leave the confirmed state intact',async()=>{
 const native=JSON.stringify({route:{rules:[],final:'direct-out'},dns:{servers:[{type:'local',tag:'dns'}],final:'dns'}});
 let catalog={profiles:[{id:'profile_active',template:'custom',label:'active',core:{proxy_mode:'redirect',tcpip_stack:'system'},native}],active:'profile_active',revision:'v1',enabled:true,running:{client:true},control:{}};
 let fail=false;const requests=[];const uci=uciFixture([]),{hp}=loadHomeproxy({uci});
 const view=loadClientView({uci,hp,features:{},catalog,update:async request=>{requests.push(request);if(fail)return {error:'start failed'};catalog={...catalog,enabled:request.enabled,running:{client:request.enabled}};return catalog;}});
 const map=await renderClientForm(view,'homeproxy'),button=map.rendered.all().find(n=>n.attributes.role==='switch');
 assert.equal(button.tag,'button');assert.equal(button.attributes['aria-checked'],'true');assert.equal(button.textContent,'Stop client');
 await button.attributes.click();assert.equal(requests[0].enabled,false);assert.equal(button.attributes['aria-checked'],'false');assert.equal(button.textContent,'Start client');
 fail=true;await button.attributes.click();assert.equal(button.attributes['aria-checked'],'false');assert.equal(button.disabled,false);assert.equal(map.rendered.all().some(n=>n.textContent==='start failed'),true);
});

function creationCatalog(){
 const native=JSON.stringify({route:{rules:[],rule_set:[],final:'direct-out'},dns:{servers:[{tag:'dns',type:'local'}],rules:[],final:'dns',disable_cache:false,cache_capacity:0},http_clients:[{tag:'advanced',detour:'direct-out',future:0}]});
 const core={proxy_mode:'redirect',tcpip_stack:'system',log_level:'warn'};
 const defaults={core,main_node:'nil',dns_server:'8.8.8.8',china_dns_server:'223.5.5.5',native};
 return {profiles:[{...structuredClone(defaults),id:'profile_active',template:'custom',label:'Source',core:{...core,log_level:'debug'},main_node:'node1'}],active:'profile_active',revision:'v1',running:{client:true},control:{},enabled:true,defaults};
}
async function creationWorkspace(){
 let modal;const uci=uciFixture([{'.name':'node1','.type':'node',type:'socks',label:'Proxy',address:'192.0.2.1'}]),{hp}=loadHomeproxy({uci});
 const view=loadClientView({uci,hp,features:{},catalog:creationCatalog(),uiOverrides:{showModal(_title,nodes){modal=nodes;for(const node of nodes)node.isConnected=true;}}});
 const map=await renderClientForm(view,'homeproxy');
 return {map,modal:()=>modal,button:(nodes,label)=>nodes.flatMap(n=>[n,...n.all()]).find(n=>n.tag==='button'&&n.children.some(c=>c.text===label))};
}
test('New starts with defaults and an empty starting point; Copy keeps the complete current draft',async()=>{
 for(const duplicate of [false,true]){
  const f=await creationWorkspace();f.map.find('log_level').formvalue=()=> 'error';f.map.root.listeners.input[0]({target:{closest:()=>null}});
  const action=f.button([f.map.rendered],duplicate?'Duplicate':'New profile');await action.attributes.click();
  const modal=f.modal(),form=Recorder.instances.filter(n=>n.config==='hp_create').at(-1);
  assert.ok(form);form.values.create.label=duplicate?'Copied':'Fresh';
  const radios=modal.flatMap(n=>n.all()).filter(n=>n.attributes.type==='radio');assert.equal(radios.length,duplicate?0:5);
  await f.button(modal,duplicate?'Create copy':'Create and edit').attributes.click();
  const created=Recorder.instances.filter(n=>n.hpRole==='profile').at(-1);
  assert.equal(created.values.profile.label,duplicate?'Copied':'Fresh');
  assert.equal(created.values.profile.log_level,duplicate?'error':'warn');assert.equal(created.values.profile.main_node,duplicate?'node1':'nil');
  assert.equal(f.map.rendered.all().some(n=>n.textContent==='Current profile: Source'),false);
  if(duplicate)assert.ok(modal[0].all().some(n=>n.children.some(c=>c.text==='Includes the unsaved changes currently shown in this profile.')));
 }
});


test('status, profile and access blocks follow visual order; router traffic stays in Interface Control',async()=>{
 const {map}=await workspace(),blocks=map.rendered.children.filter(n=>['header','section'].includes(n.tag));
 assert.deepEqual(blocks.map(n=>n.attributes.class),['hp-status-bar','hp-profile-workspace','hp-access-workspace']);
 assert.ok(blocks[0].children.some(n=>n.attributes.class==='hp-runtime-profile'),'running profile shares the status flex row');
 const flag=map.access.find('proxy_self');assert.equal(flag.tabName,'interface');assert.equal(flag.deps,undefined);assert.equal(flag.rmempty,false);
 assert.match(flag.description,/router itself/);
});
