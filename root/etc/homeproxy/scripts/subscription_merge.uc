#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { cursor } from 'uci';
import { applyPatch } from 'config_patch';
import { checkPending, section } from 'config_state';
import { same, activeProfile, validateProfileNodes } from 'profile_model';
import { nodeModel, nodeDependencies } from 'node_model';
const original=cursor(ARGV[0],ARGV[3]),fetched=cursor(ARGV[1],ARGV[3]),latest=cursor(ARGV[2],ARGV[3]);
if(!same(section(original,'subscription'),section(latest,'subscription')))die('Subscription settings changed during fetch; retry');
checkPending(cursor(),{operation:'subscription'},latest);
const removed={};original.foreach('homeproxy','node',r=>{if(!fetched.get('homeproxy',r['.name']))removed[r['.name']]=true;});
let changed=applyPatch(original,fetched,latest,['node']);
if(applyPatch(original,fetched,latest,['homeproxy'],id=>id==='subscription'))changed=true;
const model=nodeModel(latest);
latest.foreach('homeproxy','node',r=>{
 for(let dep in nodeDependencies(r))if(removed[dep])die('Surviving node references a removed node: '+r['.name']+' -> '+dep);
 if(!same(section(original,r['.name']),section(fetched,r['.name'])))model.validate(r['.name']);
});
const active=activeProfile(latest);
if(active.template==='custom' || active.main_node!=='nil')validateProfileNodes(latest,active);
if(!latest.commit('homeproxy'))die('Unable to commit merged nodes');
print(changed?'1':'0');
