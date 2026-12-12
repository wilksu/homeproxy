import test from 'node:test';
import assert from 'node:assert/strict';
import {loadProfileStore} from './support/policy-ui.mjs';
const native=JSON.stringify({route:{rules:[],rule_set:[],final:'direct-out'},dns:{servers:[{type:'local',tag:'dns'}],rules:[],final:'dns',disable_cache:false,cache_capacity:0},http_clients:[{tag:'advanced',detour:'direct-out'}]});
function initial(){return {revision:'v1',active:'profile_a',enabled:true,core:{proxy_mode:'redirect'},control:{proxy_self:'1'},profiles:['a','b'].map(id=>({id:'profile_'+id,label:id,template:'custom',main_node:'nil',sniff:'1',native}))};}
test('independent profile and access saves preserve every unrelated draft and source references',()=>{
 const snapshot=initial(),store=loadProfileStore().create(snapshot),a=store.entry('profile_a'),b=store.entry('profile_b');
 const source=a.record;a.record.sniff='0';a.model.settings([{path:['dns','cache_capacity'],value:32}]);b.record.label='edited';store.setAccess({...store.access(),proxy_self:'0'});
 const next={...snapshot,revision:'v2',profiles:[store.record('profile_a'),snapshot.profiles[1]]};store.accept(next,'profile_a');
 assert.equal(a.record,source,'mounted form closures retain their record');assert.equal(store.dirty('profile_a'),false);assert.equal(store.dirty('profile_b'),true);assert.equal(store.accessDirty(),true);assert.equal(a.model.dirty(),false);
 a.record.sniff='1';assert.equal(store.dirty('profile_a'),true,'further form changes are captured');
 const accessReply={...next,revision:'v3',control:store.access()};store.accept(accessReply,null,true);assert.equal(store.accessDirty(),false);assert.equal(store.dirty('profile_a'),true);assert.equal(store.dirty('profile_b'),true);
 assert.equal(JSON.parse(store.record('profile_a').native).dns.disable_cache,false);assert.equal(JSON.parse(store.record('profile_a').native).http_clients[0].tag,'advanced');
});
test('failed server response leaves drafts and import undo intact; metadata rename has no core change',()=>{
 const store=loadProfileStore().create(initial()),a=store.entry('profile_a');a.record.label='renamed';assert.equal(store.coreChanged('profile_a'),false);
 a.model.importPreset({...a.model.read(),dns:{...a.model.read().dns,cache_capacity:99}});
 assert.throws(()=>store.accept({error:'conflict'},a.record.id),/conflict/);assert.equal(a.model.hasImportUndo(),true);assert.equal(store.snapshot().revision,'v1');assert.equal(store.dirty(a.record.id),true);
});
test('new profiles remain local and deletable without modifying the saved catalog',()=>{
 const snapshot=initial(),store=loadProfileStore().create(snapshot);store.add({...snapshot.profiles[0],id:'profile_new',label:'new'});assert.equal(store.anyDirty(),true);assert.equal(store.snapshot().profiles.length,2);store.removeLocal('profile_new');assert.equal(store.anyDirty(),false);assert.throws(()=>store.removeLocal('profile_a'),/server/);
});

test('core, access and profile saves clear only their own dirty state',()=>{
 const snapshot=initial(),store=loadProfileStore().create(snapshot);
 store.setCore({proxy_mode:'tun'});store.setAccess({...store.access(),proxy_self:'0'});store.entry('profile_b').record.sniff='0';
 const reply={...snapshot,revision:'v2',core:store.core()};store.accept(reply,null,false,true);
 assert.equal(store.coreDirty(),false);assert.equal(store.accessDirty(),true);assert.equal(store.dirty('profile_b'),true);
 store.setCore({proxy_mode:'redirect_tun'});store.accept({...reply,revision:'v3',control:store.access()},null,true);
 assert.equal(store.coreDirty(),true);assert.equal(store.accessDirty(),false);assert.equal(store.dirty('profile_b'),true);
 assert.equal(store.snapshot().core.proxy_mode,'tun');assert.equal(store.core().proxy_mode,'redirect_tun');
 assert.throws(()=>store.accept({error:'conflict'},null,false,true),/conflict/);assert.equal(store.coreDirty(),true);
});

test('independent replies preserve each mounted draft baseline and its expected revision',()=>{
 const snapshot={...initial(),revisions:{core:'c1',control:'a1',active:'active1',nodes:'n1','profile:profile_a':'p1','profile:profile_b':'b1'}};
 const store=loadProfileStore().create(snapshot);store.entry('profile_b').record.sniff='0';
 const next={...structuredClone(snapshot),core:{proxy_mode:'tun'},control:store.access(),revisions:{...snapshot.revisions,core:'c2',control:'a2',nodes:'n2','profile:profile_b':'b2'}};
 next.profiles[1].label='Someone else edited this';store.accept(next,null,true);
 assert.deepEqual(store.revisionsFor({operation:'save_core'}),{core:'c1'});
 assert.deepEqual(store.revisionsFor({operation:'save_access'}),{control:'a2'});
 assert.deepEqual(store.revisionsFor({operation:'save_profile',id:'profile_b'}),{'profile:profile_b':'b1'});
 assert.deepEqual(store.revisionsFor({operation:'save_profile',id:'profile_new'}),{'profile:profile_new':'absent'});
 assert.equal(store.record('profile_b').sniff,'0');assert.equal(store.record('profile_b').label,'b');assert.equal(store.coreDirty(),false);
});
