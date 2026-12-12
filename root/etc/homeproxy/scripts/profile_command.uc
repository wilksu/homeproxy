#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { readfile, writefile } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import { emptyPolicy } from 'policy';
import { revisions, checkRevision, checkPending } from 'config_state';
import { catalog, activeProfile, readProfile, accessConfig, accessKeys, validateProfile, writeProfile, effectiveProfile, same, coreDefaults, coreConfig, validateCore, coreApply, profileApply } from 'profile_model';
const u=cursor(getenv('HP_UCI_CONF_DIR'),getenv('HP_UCI_SAVE_DIR'));u.load('homeproxy');
function runningState(){const response=connect().call('service','list',{name:'homeproxy'});if(type(response)!=='object')die('Service status unavailable');const instances=response.homeproxy?.instances;return {client:!!instances?.['sing-box-c']?.running,server:!!instances?.['sing-box-s']?.running};}
function nodeLabels(){const result={};u.foreach('homeproxy','node',n=>result[n['.name']]='['+n.type+'] '+(n.label||n['.name']));return result;}
function runtimeSnapshot(){
 const state=runningState();let runtime=null;try{runtime=json(readfile('/var/run/homeproxy/client-profile.json'));}catch(e){}
 return {active:activeProfile(u).id,node_labels:nodeLabels(),enabled:u.get('homeproxy','config','enabled')==='1',running:state,runtime:state.client&&runtime?{id:runtime.id,label:runtime.label}:null};
}
function snapshot(){return {...catalog(u),...runtimeSnapshot(),control:accessConfig(u),core:coreConfig(u),defaults:{sniff:'1',main_node:'nil',dns_server:'https://1.1.1.1/dns-query',china_dns_server:'223.5.5.5',native:sprintf('%J',emptyPolicy())},revisions:revisions(u)};}
function uciList(key,value){if(length(value))u.set('homeproxy','control',key,value);else u.delete('homeproxy','control',key);}
try {
 if(ARGV[0]==='refresh_runtime'){let runtime;try{runtime=json(readfile('/var/run/homeproxy/client-profile.json'));}catch(e){}const current=activeProfile(u);if(runtime&&same(effectiveProfile(runtime),effectiveProfile(current)))writefile('/var/run/homeproxy/client-profile.json',sprintf('%J',current));exit(0);}
 if(ARGV[0]==='status'){print(sprintf('%J',runtimeSnapshot()));exit(0);}
 if(ARGV[0]==='get'){print(sprintf('%J',snapshot()));exit(0);}
 const request=json(readfile(ARGV[1]));
 if(type(request)!=='object')die('Invalid client request');
 checkRevision(u,request);
 checkPending(cursor(),request,cursor(getenv('HP_ORIGINAL_CONF_DIR'),getenv('HP_ORIGINAL_SAVE_DIR')));
 const before=activeProfile(u);let apply='none',lifecycle='';
 if(request.operation==='save_profile'){
  const p=validateProfile(u,request.profile,request.profile?.id===before.id);writeProfile(u,p);
  if(p.id===before.id)apply=profileApply(u,before,p);
 } else if(request.operation==='activate_profile'){
  let p=request.profile?validateProfile(u,request.profile):validateProfile(u,readProfile(u,request.id));
  if(request.profile)writeProfile(u,p);
  u.set('homeproxy','config','active_policy',p.id);
  apply=profileApply(u,before,p);
 } else if(request.operation==='delete_profile'){
  const p=readProfile(u,request.id);if(p.template!=='custom')die('Built-in profiles cannot be deleted');if(p.id===before.id)die('Switch to another profile before deleting the active profile');u.delete('homeproxy',p.id);
 } else if(request.operation==='save_core'){
  const previous=coreConfig(u),next=validateCore(request.core);
  apply=coreApply(previous,next);
  for(let key in keys(coreDefaults))u.set('homeproxy','config',key,next[key]);
 } else if(request.operation==='save_access'){
  if(type(request.control)!=='object')die('Access control must be an object');
  for(let key in keys(request.control))if(!(key in accessKeys))die('Unknown access control setting: '+key);
  for(let key in accessKeys){const value=request.control[key];if(key in ['proxy_self','bypass_cn_traffic']){if(!(value in ['0','1']))die('Invalid access flag');}else if(key==='lan_proxy_mode'){if(!(value in ['disabled','listed_only','except_listed']))die('Invalid source selection');}else if(type(value)!=='array'||length(filter(value,v=>type(v)!=='string'||length(v)>128)))die('Invalid access list: '+key);
   if(type(value)==='array'){uciList(key,value);}else u.set('homeproxy','control',key,value);
  }
  if(!same(accessConfig(u),accessConfig(cursor(getenv('HP_ORIGINAL_CONF_DIR'),getenv('HP_ORIGINAL_SAVE_DIR')))))apply='firewall';
 } else if(request.operation==='set_enabled'){
  if(type(request.enabled)!=='bool')die('Invalid enable flag');u.set('homeproxy','config','enabled',request.enabled?'1':'0');lifecycle=request.enabled?'start':'stop';
 } else die('Unknown client operation');
 if(!u.commit('homeproxy'))die('Unable to save the candidate configuration');
 print(sprintf('%J',{apply,lifecycle}));
} catch(e){print(sprintf('%J',{error:''+e}));exit(1);}
