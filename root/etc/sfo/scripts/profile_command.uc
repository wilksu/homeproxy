#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { glob, readfile, writefile } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import { emptyPolicy, outboundReferences } from 'policy';
import { revisions, checkRevision, checkPending } from 'config_state';
import { catalog, activeProfile, readProfile, accessConfig, accessKeys, validateProfile, validateProfileNodes, writeProfile, effectiveProfile, same, coreDefaults, coreConfig, validateCore, coreApply, profileApply } from 'profile_model';
const u=cursor(getenv('SFO_UCI_CONF_DIR'),getenv('SFO_UCI_SAVE_DIR'));u.load('sfo');
function runningState(){const response=connect().call('service','list',{name:'sfo'});if(type(response)!=='object')die('Service status unavailable');const instances=response.sfo?.instances;return {client:!!instances?.['sing-box-c']?.running,server:!!instances?.['sing-box-s']?.running};}
function nodeLabels(){const result={};u.foreach('sfo','node',n=>result[n['.name']]='['+n.type+'] '+(n.label||n['.name']));return result;}
function runtimeSnapshot(){
 const state=runningState();let runtime=null;try{runtime=json(readfile('/var/run/sfo/client-profile.json'));}catch(e){}
 return {active:activeProfile(u).id,node_labels:nodeLabels(),enabled:u.get('sfo','config','enabled')==='1',running:state,runtime:state.client&&runtime?{id:runtime.id,label:runtime.label}:null};
}
function snapshot(){return {...catalog(u),...runtimeSnapshot(),control:accessConfig(u),core:coreConfig(u),defaults:{sniff:'1',main_node:'nil',dns_server:'https://1.1.1.1/dns-query',china_dns_server:'223.5.5.5',native:sprintf('%J',emptyPolicy())},revisions:revisions(u)};}
function uciList(key,value){if(length(value))u.set('sfo','control',key,value);else u.delete('sfo','control',key);}
function nodeReferences(uci,ids,inactiveOnly){
 const removing={};for(let id in ids)removing[id]=true;
 const active=activeProfile(uci).id,refs=[],seen={};
 const addRef=text=>{if(!seen[text]){seen[text]=true;push(refs,text);}};
 uci.foreach('sfo','policy_profile',p=>{
  if((p['.name']===active)===!!inactiveOnly)return;
  const label=p.label||p['.name'];
  if(p.main_node&&removing[p.main_node])addRef(label+' · main_node');
  if(p.native){
   let native=null;try{native=json(p.native);}catch(e){addRef(label+' · native');return;}
   for(let tag in outboundReferences(native)){
    const id=match(tag,/^cfg-(.+)-out$/)?.[1];
    if(id&&removing[id])addRef(label+' · native');
   }
  }
 });
 if(!inactiveOnly){
  uci.foreach('sfo','node',n=>{
   if(removing[n['.name']])return;
   const label=n.label||n['.name'];
   for(let field in ['group_nodes','group_default','node_detour']){
    const value=n[field];
    for(let id in type(value)==='array'?value:[value])if(id&&removing[id])addRef(label+' · '+field);
   }
  });
 }
 return refs;
}
function checkHomeproxyRunning(){
 let response=null;try{response=connect()?.call('service','list',{name:'homeproxy'});}catch(e){}
 const instances=response?.homeproxy?.instances;
 if(instances?.['sing-box-c']?.running || instances?.['sing-box-s']?.running)
  die('HomeProxy is currently running. Stop HomeProxy before starting SFO.');
 const proc=getenv('SFO_PROC_ROOT') || '/proc';
 for(let p in glob(proc+'/[0-9]*/cmdline') || []){
  let raw='';
  try{raw=readfile(p) || '';}catch(e){}
  const args=split(raw,"\x00");
  const prog=args[0] || '';
  if((prog==='sing-box' || substr(prog,-9)==='/sing-box') &&
     ('/var/run/homeproxy/sing-box-c.json' in args || '/var/run/homeproxy/sing-box-s.json' in args))
   die('HomeProxy is currently running. Stop HomeProxy before starting SFO.');
 }
}
try {
 if(ARGV[0]==='refresh_runtime'){let runtime;try{runtime=json(readfile('/var/run/sfo/client-profile.json'));}catch(e){}const current=activeProfile(u);if(runtime&&same(effectiveProfile(runtime),effectiveProfile(current)))writefile('/var/run/sfo/client-profile.json',sprintf('%J',current));exit(0);}
 if(ARGV[0]==='status'){print(sprintf('%J',runtimeSnapshot()));exit(0);}
 if(ARGV[0]==='get'){print(sprintf('%J',snapshot()));exit(0);}
 const request=json(readfile(ARGV[1]));
 if(type(request)!=='object')die('Invalid client request');
 checkRevision(u,request);
 checkPending(cursor(),request,cursor(getenv('SFO_ORIGINAL_CONF_DIR'),getenv('SFO_ORIGINAL_SAVE_DIR')));
 const before=activeProfile(u);let apply='none',lifecycle='';
 if(request.operation==='save_profile'){
  const p=validateProfile(u,request.profile,request.profile?.id===before.id);writeProfile(u,p);
  if(p.id===before.id)apply=profileApply(u,before,p);
 } else if(request.operation==='activate_profile'){
  let p=request.profile?validateProfile(u,request.profile):validateProfile(u,readProfile(u,request.id));
  if(request.profile)writeProfile(u,p);
  u.set('sfo','config','active_policy',p.id);
  apply=profileApply(u,before,p);
 } else if(request.operation==='delete_profile'){
  const p=readProfile(u,request.id);if(p.template!=='custom')die('Built-in profiles cannot be deleted');if(p.id===before.id)die('Switch to another profile before deleting the active profile');u.delete('sfo',p.id);
 } else if(request.operation==='delete_nodes'){
  if(type(request.ids)!=='array' || !length(request.ids))die('Select at least one node to delete');
  const ids=[],seen={};
  for(let id in request.ids){
   if(type(id)!=='string' || !match(id,/^[a-zA-Z0-9_]{1,64}$/))die('Invalid node ID');
   if(seen[id])continue;
   if(u.get('sfo',id)!=='node')die('Node is missing: '+id);
   seen[id]=true;push(ids,id);
  }
  const blocked=nodeReferences(u,ids,false);
  if(length(blocked))die('These nodes are still referenced. Update these settings before removing them: '+join('; ',blocked));
  const inactive=nodeReferences(u,ids,true);
  const confirmed=request.confirmed_inactive;
  const allConfirmed=type(confirmed)==='array'?length(filter(inactive,ref=>!(ref in confirmed)))===0:true;
  if(length(inactive) && (request.allow_inactive!==true || !allConfirmed)){
   print(sprintf('%J',{error:'These nodes are referenced by inactive profiles: '+join('; ',inactive),code:'inactive_references',inactive_references:inactive}));
   exit(1);
  }
  for(let id in ids)u.delete('sfo',id);
  if(before.template==='custom' || before.main_node!=='nil')validateProfileNodes(u,before);
 } else if(request.operation==='save_core'){
  const previous=coreConfig(u),next=validateCore(request.core);
  apply=coreApply(previous,next);
  for(let key in keys(coreDefaults))u.set('sfo','config',key,next[key]);
 } else if(request.operation==='save_access'){
  if(type(request.control)!=='object')die('Access control must be an object');
  for(let key in keys(request.control))if(!(key in accessKeys))die('Unknown access control setting: '+key);
  for(let key in accessKeys){const value=request.control[key];if(key in ['proxy_self','bypass_cn_traffic']){if(!(value in ['0','1']))die('Invalid access flag');}else if(key==='lan_proxy_mode'){if(!(value in ['disabled','listed_only','except_listed']))die('Invalid source selection');}else if(type(value)!=='array'||length(filter(value,v=>type(v)!=='string'||length(v)>128)))die('Invalid access list: '+key);
   if(type(value)==='array'){uciList(key,value);}else u.set('sfo','control',key,value);
  }
  if(!same(accessConfig(u),accessConfig(cursor(getenv('SFO_ORIGINAL_CONF_DIR'),getenv('SFO_ORIGINAL_SAVE_DIR')))))apply='firewall';
 } else if(request.operation==='set_enabled'){
  if(type(request.enabled)!=='bool')die('Invalid enable flag');if(request.enabled)checkHomeproxyRunning();u.set('sfo','config','enabled',request.enabled?'1':'0');lifecycle=request.enabled?'start':'stop';
 } else die('Unknown client operation');
 if(!u.commit('sfo'))die('Unable to save the candidate configuration');
 print(sprintf('%J',{apply,lifecycle}));
} catch(e){print(sprintf('%J',{error:''+e}));exit(1);}
