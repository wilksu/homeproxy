import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from './support/luci-form.mjs';
import {loadPolicyTransfer} from './support/policy-ui.mjs';

const sample=()=>({route:{final:'overseas',rules:[{type:'logical',mode:'or',rules:[{domain:['example.test'],invert:false,future:0}],action:'route',outbound:'overseas'}],rule_set:[{tag:'local',type:'local',format:'binary',path:'/tmp/local.srs'}]},dns:{final:'d',servers:[{tag:'d',type:'udp',server:'223.5.5.5',detour:'direct'}],rules:[],reverse_mapping:false,cache_capacity:0},http_clients:[{tag:'fetch',detour:'overseas',future:{zero:0,flag:false}}]});
const transfer=loadPolicyTransfer();
test('profile IDs require only getRandomValues, without a secure-context randomUUID API',()=>{
 let count=0;const local=loadPolicyTransfer({crypto:{getRandomValues:bytes=>{bytes.fill(++count);return bytes;}}});
 const first=local.newID(),second=local.newID();assert.match(first,/^profile_[a-f0-9]{32}$/);assert.notEqual(first,second);
});
test('native transfer preserves logical rules, unknown fields, false and zero while binding only outbound references',()=>{
 const original=sample(),source=JSON.stringify(original);
 const parsed=transfer.parse(source),next=transfer.bind(parsed,{overseas:'main-out',direct:'direct-out'},['main-out','direct-out']);
 assert.equal(JSON.stringify(original),source);
 assert.equal(next.route.final,'main-out');assert.equal(next.route.rules[0].outbound,'main-out');
 assert.equal(next.dns.servers[0].detour,'direct-out');assert.equal(next.http_clients[0].detour,'main-out');
 assert.deepEqual(next.http_clients[0].future,{zero:0,flag:false});assert.equal(next.dns.cache_capacity,0);assert.equal(next.dns.reverse_mapping,false);
 assert.deepEqual(next.route.rules[0].rules,original.route.rules[0].rules);
 assert.deepEqual(transfer.resources(next),['/tmp/local.srs']);
 assert.deepEqual(transfer.parse(JSON.stringify(next)),next);
});
test('incomplete bindings, full configurations, invalid references and oversize files fail without edits',()=>{
 const source=sample();assert.throws(()=>transfer.bind(source,{},['direct-out']),/Select a local outbound/);
 assert.equal(source.route.final,'overseas');
 assert.throws(()=>transfer.parse(JSON.stringify({...source,inbounds:[]})),/Only route/);
 assert.throws(()=>transfer.parse(JSON.stringify({...source,dns:{...source.dns,final:'missing'}})),/Missing reference/);
 assert.throws(()=>transfer.parse(' '.repeat(512*1024+1)),/512 KiB/);
 assert.throws(()=>transfer.parse('{'),/JSON|position|property/);
});
function harness(){
 let modal,imports=[],current=true;
 const connect=(node,value)=>{node.isConnected=value;node.children.forEach(child=>connect(child,value));};
 const ui={showModal(title,nodes){modal=createElement('div',{},nodes);modal.title=title;connect(modal,true);},hideModal(){connect(modal,false);}};
 const editor=loadPolicyTransfer({ui});
 const defaults={core:{proxy_mode:'redirect',sniff:'0'},main_node:'nil'};
 const open=()=>editor.openImport({labels:{node1:'Local proxy'},defaults,existingNames:()=>['Existing'],isCurrent:()=>current,onImport:record=>{imports.push(record);}});
 return {editor,open,get modal(){return modal;},imports,stale(){current=false;},button:label=>modal.all().find(n=>n.tag==='button'&&n.children.some(c=>c.text===label)),field:label=>modal.all().find(n=>n.attributes['aria-label']===label)};
}
test('import requires review and local bindings, creates only a new draft, and cancel preserves all state',async()=>{
 const h=harness();h.open();h.field('Native JSON').value=JSON.stringify(sample());
 assert.equal(h.button('Create imported draft').attributes.disabled,'');
 h.button('Check and bind outbounds').attributes.click();
 h.field('Profile name').value='Imported';h.field('Bind outbound overseas').value='main-out';h.field('Bind outbound direct').value='direct-out';
 await h.button('Create imported draft').attributes.click();assert.equal(h.imports.length,0,'main-out requires a selected node');
 h.field('Proxy node or group').value='node1';await h.button('Create imported draft').attributes.click();
 assert.equal(h.imports.length,1);assert.equal(h.imports[0].template,'custom');assert.equal(h.imports[0].main_node,'node1');assert.match(h.imports[0].id,/^profile_/);
 assert.equal(JSON.parse(h.imports[0].native).route.final,'main-out');
 h.open();h.button('Cancel').attributes.click();assert.equal(h.imports.length,1);
});
test('editing the source invalidates reviewed bindings and stale confirmations cannot import',async()=>{
 const h=harness();h.open();const source=h.field('Native JSON');source.value=JSON.stringify(sample());h.button('Check and bind outbounds').attributes.click();
 source.value='{}';source.listeners.input[0]();assert.equal(h.button('Create imported draft').disabled,true);await h.button('Create imported draft').attributes.click();assert.equal(h.imports.length,0);
 source.value=JSON.stringify(sample());h.button('Check and bind outbounds').attributes.click();h.stale();await h.button('Create imported draft').attributes.click();assert.equal(h.imports.length,0);
});
test('export downloads a plain native fragment without generated ingress or node credentials',()=>{
 const h=harness(),p=sample();h.editor.openExport(p,'My policy');
 const link=h.modal.all().find(n=>n.tag==='a');
 assert.equal(link.attributes.download,'My_policy.json');
 assert.deepEqual(JSON.parse(decodeURIComponent(link.attributes.href.split(',').slice(1).join(','))),p);
 assert.equal(h.modal.all().find(n=>n.tag==='textarea').attributes.readonly,'');
});
test('file reads reject oversize input and late completion cannot replace typed source or reopen a closed dialog',async()=>{
 const h=harness();h.open();const file=h.field('Choose policy file');let read=false;
 await file.attributes.change({target:{files:[{size:512*1024+1,text:()=>{read=true;}}]}});assert.equal(read,false);
 let done;const pending=file.attributes.change({target:{files:[{size:10,text:()=>new Promise(resolve=>done=resolve)}]}});
 const source=h.field('Native JSON');source.value='typed source';source.listeners.input[0]();done('late file');await pending;
 assert.equal(source.value,'typed source');assert.equal(h.button('Check and bind outbounds').disabled,false);
 const closing=file.attributes.change({target:{files:[{size:10,text:()=>new Promise(resolve=>done=resolve)}]}});
 h.button('Cancel').attributes.click();done('closed file');await closing;assert.equal(h.modal.isConnected,false);assert.equal(h.imports.length,0);
});
