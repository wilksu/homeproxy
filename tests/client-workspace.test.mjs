import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSfo } from './support/luci-form.mjs';
import { loadClientView, renderClientForm, uciFixture, Recorder } from './support/client-view.mjs';

async function workspace({ hosts = {}, service } = {}) {
 const uci = uciFixture([{ '.name': 'config', '.type': 'sfo' }]);
 const { sfo } = loadSfo({ uci });
 const view = loadClientView({ sfo, uci, service, features: { version: '1.14.6', sfo_has_tproxy: true, sfo_has_tun: true, sfo_has_ip_full: true, with_gvisor: true } });
 const map = await renderClientForm(view, 'sfo', hosts, {}, { sfo: { instances: { 'sing-box-c': { running: true } } } });
 return { map, view };
}

test('nine core fields have a global map; sniff stays in the six-tab profile editor',async()=>{
 const {map}=await workspace();
 assert.deepEqual(map.children[0].tab_names,['basic','routing_rule','dns','dns_server','dns_rule','ruleset']);
 assert.equal(map.find('sniff').tabName,'basic');
 for(const key of ['proxy_mode','ipv6_support','log_level','bind_interface','tcpip_stack','udp_mapping','udp_filtering','udp_timeout','udp_nat_max']){assert.ok(map.core.find(key));assert.equal(map.find(key),null,key);}
 const access=map.access;
 assert.deepEqual(access.children[0].tab_names,['interface','sources','destinations']);
 assert.equal(access.find('bind_interface'),null);
 assert.equal(map.find('listen_interfaces'),null);
 assert.deepEqual(access.find('lan_proxy_ipv6_ips').deps,[{'sfo_access.control.lan_proxy_mode':'listed_only'}]);
 assert.ok(map.core.find('udp_timeout').deps.every(dep=>Object.hasOwn(dep,'sfo_core.config.proxy_mode')));
 assert.equal(map.find('native'),null);
});

test('advanced tuning stays collapsed inside the same nine-field core map',async()=>{
 const {map}=await workspace(),details=map.core.root.all().find(n=>n.tag==='details');
 assert.equal(details.attributes.class,'sfo-advanced-core');assert.notEqual(details.open,true);
 assert.deepEqual(details.children.slice(1).map(n=>n.attributes['data-name']),['tcpip_stack','udp_mapping','udp_filtering','udp_timeout','udp_nat_max','log_level']);
 assert.deepEqual(map.core.root.children.filter(n=>n.tag!=='details').map(n=>n.attributes['data-name']),['proxy_mode','ipv6_support','bind_interface']);
 assert.equal(map.core.children.length,1);assert.equal(map.core.children[0].children.length,9);
 assert.equal(map.core.find('udp_timeout').formvalue(),'');assert.equal(map.core.find('udp_nat_max').formvalue(),'');
 assert.equal(map.core.find('udp_timeout').placeholder,'300');assert.equal(map.core.find('udp_nat_max').placeholder,'0');
 assert.match(map.core.find('udp_timeout').description,/300 seconds/);assert.match(map.core.find('udp_nat_max').description,/unlimited/);
 assert.equal(map.access.find('listen_interfaces').description,'Only process traffic from specific interfaces. Leave empty for all.');
});

test('workspace tabs keep every map mounted, retain drafts and expose keyboard navigation',async()=>{
 const {map}=await workspace(),root=map.rendered;
 const tabs=root.all().filter(n=>n.attributes.role==='tab'),panels=root.children.filter(n=>n.attributes.role==='tabpanel');
 const maps=[map,map.access,map.core],roots=maps.map(m=>m.root);
 assert.deepEqual(tabs.map(n=>n.children[0].text),['Profiles','Access Control','Core Environment']);
 assert.equal(root.all().find(n=>n.attributes.role==='tablist').tag,'ul');
 assert.deepEqual(panels.map(n=>n.hidden),[false,true,true]);
 for(let i=0;i<3;i++){assert.equal(tabs[i].attributes['aria-controls'],panels[i].attributes.id);assert.equal(panels[i].attributes['aria-labelledby'],tabs[i].attributes.id);}
 map.find('sniff').formvalue=()=> '0';map.root.listeners.input[0]({target:{closest:()=>null}});
 map.access.find('proxy_self').formvalue=()=> '0';map.access.root.listeners.input[0]();
 map.core.find('udp_timeout').formvalue=()=> '123';map.core.root.listeners.input[0]();
 for(let i=0;i<3;i++){
  tabs[i].attributes.click();
  assert.deepEqual(panels.map(n=>n.hidden),panels.map((_,j)=>j!==i));
  assert.deepEqual(tabs.map(n=>n.attributes['aria-selected']),tabs.map((_,j)=>String(j===i)));
  assert.deepEqual(tabs.map(n=>n.attributes.tabindex),tabs.map((_,j)=>j===i?'0':'-1'));
  assert.deepEqual(maps.map(m=>m.root),roots);assert.equal(Recorder.instances.filter(n=>n.sfoRole).length,3);
  assert.deepEqual(root.all().filter(n=>n.attributes.class==='sfo-tab-dirty').map(n=>n.hidden),[false,false,false]);
 }
 let prevented=0;
 for(const [index,key,next] of [[2,'ArrowRight',0],[0,'End',2],[2,'Home',0],[0,'ArrowLeft',2],[2,'ArrowLeft',1]]){
  tabs[index].attributes.keydown({key,preventDefault(){prevented++;}});
  assert.equal(tabs[next].attributes['aria-selected'],'true');
 }
 assert.equal(prevented,5);
 assert.equal(map.core.find('udp_timeout').formvalue(),'123');assert.equal(map.find('sniff').formvalue(),'0');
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
 assert.ok(map.find('dns_server'));
 assert.ok(map.find('china_dns_server'));
 assert.equal(map.find('_dns_hint'), null);
 assert.notEqual(map.core.find('udp_mapping').vallist[0], 'endpoint_independent');
});

test('status follows the client instance and treats an RPC failure as unknown', async () => {
 let response = { sfo: { instances: { 'sing-box-s': { running: true } } } };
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
 const profiles=['active','other'].map(name=>({id:'profile_'+name,label:name,template:'custom',sniff:'1',native}));
 const catalog={profiles,core,active:'profile_active',revision:'v1',control:{},running:{client:true},enabled:true};
 const uci=uciFixture([{'.name':'config','.type':'sfo'}]),{sfo}=loadSfo({uci});let modal,deleted=false;
 const view=loadClientView({uci,sfo,features:{},catalog,uiOverrides:{showModal(title,nodes){modal=nodes;}},update:async request=>{assert.equal(request.operation,'delete_profile');deleted=true;return {...catalog,profiles:[profiles[0]],revision:'v2'};}});
 const map=await renderClientForm(view,'sfo'),root=map.rendered;
 const picker=root.all().find(node=>node.tag==='select'&&node.attributes['aria-label']==='Profile to view or edit');picker.value='profile_other';await picker.attributes.change();
 const deleteButton=root.all().find(node=>node.tag==='button'&&node.children.some(c=>c.text==='Delete'));deleteButton.attributes.click();
 const confirm=modal.at(-1).children.find(node=>node.tag==='button'&&node.children.some(c=>c.text==='Delete'));await confirm.attributes.click();
 assert.equal(deleted,true);assert.equal(root.inert,false);assert.equal(picker.disabled,false);
 assert.equal(picker.value,'profile_active');
});


test('presets allow bindings and runtime fields but expose no native rule editor',async()=>{
 const {map}=await workspace();
 assert.equal(map.readonly,false);
 for(const key of ['main_node','dns_server','china_dns_server','sniff'])assert.equal(map.find(key).readonly,false,key);
 assert.equal(map.find('label').readonly,true);
 assert.equal(map.access.readonly,false);
 const buttons=map.rendered.all().filter(n=>n.tag==='button');
 assert.equal(buttons.find(n=>n.textContent==='Save current profile').hidden,false);
 assert.equal(buttons.find(n=>n.children.some(c=>c.text==='Delete')).hidden,true);
 assert.equal(buttons.some(n=>n.children.some(c=>c.text==='Policy operations')),false);
 assert.equal(buttons.some(n=>n.children.some(c=>c.text==='Reset DNS addresses')),true);
 const input=map.find('sniff');input.formvalue=()=> '0';
 const root=map.rendered;map.root.listeners.input[0]({target:{closest:()=>null}});
 assert.equal(root.all().find(n=>n.textContent==='Save current profile').disabled,false);
});

test('preset DNS edits directly in Basic Settings and resets in draft without modals',async()=>{
 let modal,saved=[];
 const core={proxy_mode:'redirect',log_level:'error'},p={id:'preset_global',label:'Global proxy',template:'global',main_node:'node1',dns_server:'8.8.8.8',china_dns_server:'119.29.29.29',sniff:'0',native:null};
 const catalog={profiles:[p],core,active:p.id,revision:'v1',control:{proxy_self:'0'},running:{client:false},enabled:false};
 const uci=uciFixture([{'.name':'node1','.type':'node',type:'socks',label:'Proxy'}]),{sfo}=loadSfo({uci});
 const view=loadClientView({uci,sfo,features:{},catalog,preview:async(_profile,params)=>({policy:{route:{final:'main-out',rules:[],rule_set:[]},dns:{final:'default-dns',servers:[{type:'udp',tag:'default-dns',server:params.china_dns_server,detour:'direct-out'},{type:'udp',tag:'proxy-dns',server:params.dns_server,detour:'main-out'}],rules:[]}}}),
  update:async request=>{saved.push(request);return {...catalog,profiles:[request.profile],revision:'v2'};},uiOverrides:{showModal(_title,nodes){modal=nodes;}}});
 const map=await renderClientForm(view,'sfo');await Promise.resolve();
 const buttons=(nodes,label)=>nodes.flatMap(n=>[n,...n.all()]).filter(n=>n.tag==='button'&&(n.textContent===label||n.children.some(c=>c.text===label)));
 const edits=buttons([map.rendered],'Edit');assert.equal(edits.length,0,'preset DNS servers tab stays read-only');
 map.find('dns_server').formvalue=()=> '1.0.0.1';
 await buttons([map.rendered],'Save current profile')[0].attributes.click();
 assert.equal(modal,undefined);
 assert.equal(saved[0].profile.dns_server,'1.0.0.1');assert.equal(saved[0].profile.china_dns_server,p.china_dns_server);assert.equal(saved[0].profile.native,null);assert.equal(saved[0].profile.sniff,'0');assert.equal('core' in saved[0].profile,false);
 await buttons([map.rendered],'Reset DNS addresses')[0].attributes.click();assert.equal(modal,undefined);assert.equal(saved.length,1);
 await buttons([map.rendered],'Save current profile')[0].attributes.click();
 assert.equal(saved[1].profile.dns_server,'https://1.1.1.1/dns-query');assert.equal(saved[1].profile.china_dns_server,'223.5.5.5');assert.equal(saved[1].profile.sniff,'0');assert.equal(saved[1].profile.main_node,'node1');
});

test('power is an immediate two-state button, and failed requests leave the confirmed state intact',async()=>{
 const native=JSON.stringify({route:{rules:[],final:'direct-out'},dns:{servers:[{type:'local',tag:'dns'}],final:'dns'}});
 let catalog={core:{proxy_mode:'redirect',tcpip_stack:'system'},profiles:[{id:'profile_active',template:'custom',label:'active',sniff:'1',native}],active:'profile_active',revision:'v1',enabled:true,running:{client:true},control:{}};
 let fail=false;const requests=[];const uci=uciFixture([]),{sfo}=loadSfo({uci});
 const view=loadClientView({uci,sfo,features:{},catalog,update:async request=>{requests.push(request);if(fail)return {error:'start failed'};catalog={...catalog,enabled:request.enabled,running:{client:request.enabled}};return catalog;}});
 const map=await renderClientForm(view,'sfo'),button=map.rendered.all().find(n=>n.attributes.role==='switch');
 assert.equal(button.tag,'button');assert.equal(button.attributes['aria-checked'],'true');assert.equal(button.textContent,'Stop client');
 await button.attributes.click();assert.equal(requests[0].enabled,false);assert.equal(button.attributes['aria-checked'],'false');assert.equal(button.textContent,'Start client');
 fail=true;await button.attributes.click();assert.equal(button.attributes['aria-checked'],'false');assert.equal(button.disabled,false);assert.equal(map.rendered.all().some(n=>n.textContent==='start failed'),true);
});

function creationCatalog(){
 const native=JSON.stringify({route:{rules:[],rule_set:[],final:'direct-out'},dns:{servers:[{tag:'dns',type:'local'}],rules:[],final:'dns',disable_cache:false,cache_capacity:0},http_clients:[{tag:'advanced',detour:'direct-out',future:0}]});
 const core={proxy_mode:'redirect',tcpip_stack:'system',log_level:'warn'};
 const defaults={sniff:'1',main_node:'nil',dns_server:'8.8.8.8',china_dns_server:'223.5.5.5',native};
 return {core,profiles:[{...structuredClone(defaults),id:'profile_active',template:'custom',label:'Source',sniff:'0',main_node:'node1'}],active:'profile_active',revision:'v1',running:{client:true},control:{},enabled:true,defaults};
}
async function creationWorkspace(){
 let modal;const uci=uciFixture([{'.name':'node1','.type':'node',type:'socks',label:'Proxy',address:'192.0.2.1'}]),{sfo}=loadSfo({uci});
 const view=loadClientView({uci,sfo,features:{},catalog:creationCatalog(),uiOverrides:{showModal(_title,nodes){modal=nodes;for(const node of nodes)node.isConnected=true;}}});
 const map=await renderClientForm(view,'sfo');
 return {map,modal:()=>modal,button:(nodes,label)=>nodes.flatMap(n=>[n,...n.all()]).find(n=>n.tag==='button'&&n.children.some(c=>c.text===label))};
}
test('New starts with defaults and an empty starting point; Copy keeps the complete current draft',async()=>{
 for(const duplicate of [false,true]){
  const f=await creationWorkspace();f.map.find('sniff').formvalue=()=> '1';f.map.root.listeners.input[0]({target:{closest:()=>null}});
  const action=f.button([f.map.rendered],duplicate?'Duplicate':'New profile');await action.attributes.click();
  const modal=f.modal(),form=Recorder.instances.filter(n=>n.config==='sfo_create').at(-1);
  assert.ok(form);form.values.create.label=duplicate?'Copied':'Fresh';
  const radios=modal.flatMap(n=>n.all()).filter(n=>n.attributes.type==='radio');assert.equal(radios.length,duplicate?0:5);
  await f.button(modal,duplicate?'Create copy':'Create and edit').attributes.click();
  const created=Recorder.instances.filter(n=>n.sfoRole==='profile').at(-1);
  assert.equal(created.values.profile.label,duplicate?'Copied':'Fresh');
  assert.equal(created.values.profile.sniff,'1');assert.equal('log_level' in created.values.profile,false);assert.equal(created.values.profile.main_node,duplicate?'node1':'nil');
  assert.equal(f.map.rendered.all().some(n=>n.textContent==='Current profile: Source'),false);
  if(duplicate)assert.ok(modal[0].all().some(n=>n.children.some(c=>c.text==='Includes the unsaved changes currently shown in this profile.')));
 }
});


test('profiles open first beneath the status and workspace tabs; router traffic stays in Interface Control',async()=>{
 const {map}=await workspace(),blocks=map.rendered.children.filter(n=>n.attributes?.id==='status_bar'||n.tag==='section');
 assert.equal(map.rendered.all().some(n=>n.tag==='header'||n.tag==='footer'),false,'avoid global theme <header>/<footer> tag styling collisions');
 assert.deepEqual(blocks.map(n=>n.attributes.class),['cbi-section sfo-status-bar','cbi-section sfo-profile-workspace','cbi-section sfo-access-workspace','cbi-section sfo-core-workspace']);
 assert.deepEqual(blocks.slice(1).map(n=>n.hidden),[false,true,true]);
 assert.ok(blocks[0].children.some(n=>n.attributes.class==='sfo-runtime-profile'),'running profile shares the status flex row');
 const flag=map.access.find('proxy_self');assert.equal(flag.tabName,'interface');assert.equal(flag.deps,undefined);assert.equal(flag.rmempty,false);
 assert.match(flag.description,/router itself\. Save access control/);
});

test('independent core save preserves profile and access edits and sends only global settings',async()=>{
 const catalog=creationCatalog(),requests=[],events={};
 const uci=uciFixture([]),{sfo}=loadSfo({uci});
 const view=loadClientView({uci,sfo,features:{},catalog,windowEvents:events,update:async request=>{
  requests.push(request);return {...catalog,core:request.core,revision:'v2'};
 }});
 const map=await renderClientForm(view,'sfo'),root=map.rendered;
 events.beforeunload({preventDefault(){throw new Error('clean page must not guard');}});
 map.core.find('log_level').formvalue=()=> 'error';map.core.root.listeners.input[0]();
 let coreGuard=false;events.beforeunload({preventDefault(){coreGuard=true;}});assert.equal(coreGuard,true);
 map.find('sniff').formvalue=()=> '1';map.root.listeners.input[0]({target:{closest:()=>null}});
 map.access.find('proxy_self').formvalue=()=> '0';map.access.root.listeners.input[0]();
 map.core.find('log_level').formvalue=()=> 'error';map.core.root.listeners.input[0]();
 const button=root.all().find(n=>n.tag==='button'&&n.children.some(c=>c.text==='Save core environment'));
 assert.equal(button.disabled,false);await button.attributes.click();
 assert.equal(requests.length,1);assert.equal(requests[0].operation,'save_core');assert.equal(requests[0].core.log_level,'error');
 assert.equal('profile' in requests[0],false);assert.equal('control' in requests[0],false);assert.equal('sniff' in requests[0].core,false);
 assert.equal(button.disabled,true);
 const dirty=root.all().filter(n=>n.attributes.class==='sfo-dirty');assert.deepEqual(dirty.map(n=>n.dataset.dirty),['true','true','false']);
 assert.deepEqual(root.all().filter(n=>n.attributes.class==='sfo-tab-dirty').map(n=>n.hidden),[false,false,true]);
 let prevented=false;events.beforeunload({preventDefault(){prevented=true;}});assert.equal(prevented,true);
});

test('switching profiles preserves unsaved drafts directly without confirm prompts',async()=>{
 const catalog=creationCatalog();catalog.profiles.push({...structuredClone(catalog.profiles[0]),id:'profile_other',label:'Other'});
 const uci=uciFixture([]),{sfo}=loadSfo({uci});let guards=0;
 const view=loadClientView({uci,sfo,features:{},catalog,confirm:()=>{guards++;return false;}});
 const map=await renderClientForm(view,'sfo'),root=map.rendered;
 map.find('sniff').formvalue=()=> '1';map.root.listeners.input[0]({target:{closest:()=>null}});
 const picker=root.all().find(n=>n.tag==='select'&&n.attributes['aria-label']==='Profile to view or edit');
 picker.value='profile_other';await picker.attributes.change();assert.equal(guards,0);assert.equal(picker.value,'profile_other');
 picker.value='profile_active';await picker.attributes.change();
 assert.equal(Recorder.instances.filter(n=>n.sfoRole==='profile').at(-1).values.profile.sniff,'1');
 assert.equal(root.all().find(n=>n.textContent==='Save current profile').disabled,false);
});

test('inline status bar switcher and Use this profile activate directly without modals',async()=>{
 let catalog=creationCatalog();catalog.profiles.push({...structuredClone(catalog.profiles[0]),id:'profile_other',label:'Other'});
 const uci=uciFixture([]),{sfo}=loadSfo({uci}),requests=[];
 const view=loadClientView({uci,sfo,features:{},catalog,update:async request=>{
  requests.push(request);catalog={...catalog,active:request.profile.id,revision:'v'+requests.length};return catalog;
 },uiOverrides:{showModal(){throw new Error('Unexpected confirmation modal');}}});
 const map=await renderClientForm(view,'sfo'),root=map.rendered;
 const activePicker=root.all().find(n=>n.tag==='select'&&n.attributes['aria-label']==='Switch profile');
 const applyActive=root.all().find(n=>n.tag==='button'&&n.attributes.class?.includes('sfo-runtime-apply'));
 assert.equal(activePicker.value,'profile_active');assert.equal(applyActive.hidden,true);
 activePicker.value='profile_other';activePicker.attributes.change();
 assert.equal(applyActive.hidden,false);assert.equal(applyActive.disabled,false);
 await applyActive.attributes.click();
 assert.equal(requests.length,1);assert.equal(requests[0].operation,'activate_profile');assert.equal(requests[0].profile.id,'profile_other');
 assert.equal(activePicker.value,'profile_other');assert.equal(applyActive.hidden,true);
 const picker=root.all().find(n=>n.tag==='select'&&n.attributes['aria-label']==='Profile to view or edit');
 picker.value='profile_active';await picker.attributes.change();
 const useProfile=root.all().find(n=>n.tag==='button'&&n.textContent==='Use this profile');
 await useProfile.attributes.click();
 assert.equal(requests.length,2);assert.equal(requests[1].profile.id,'profile_active');assert.equal(activePicker.value,'profile_active');
});
