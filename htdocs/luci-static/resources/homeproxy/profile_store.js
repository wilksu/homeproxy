/* SPDX-License-Identifier: GPL-2.0-only */
'use strict';
'require baseclass';
'require homeproxy.policy_draft as policyDraft';
const clone = value => JSON.parse(JSON.stringify(value));
function canonical(value) {
 if(Array.isArray(value)) return value.map(canonical);
 if(!value || typeof value !== 'object') return value;
 return Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])]));
}
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const accessDefaults={listen_interfaces:[],proxy_self:'1',lan_proxy_mode:'disabled',lan_proxy_ipv4_ips:[],lan_proxy_ipv6_ips:[],lan_proxy_mac_addrs:[],lan_direct_ipv4_ips:[],lan_direct_ipv6_ips:[],lan_direct_mac_addrs:[],bypass_ipv4:[],bypass_ipv6:[],bypass_cn_traffic:'0'};
function create(snapshot, optionsFor = () => ({})) {
 let saved=clone(snapshot), core=clone(snapshot.core), access={...clone(accessDefaults),...clone(snapshot.control)}, drafts=new Map();
 function entry(id) {
  if(drafts.has(id))return drafts.get(id);
  const original=saved.profiles.find(p=>p.id===id);if(!original)throw new Error(_('Profile no longer exists.'));
  return add(original);
 }
 function add(record) {
  const value={record:clone(record),model:null,error:null};
  if(record.template==='custom')try{value.model=policyDraft.create(record.native,optionsFor(value.record));}catch(error){value.error=error;}
  drafts.set(record.id,value);return value;
 }
 function record(id) {const value=entry(id),result=clone(value.record);if(value.model)result.native=value.model.serialize();return result;}
 function dirty(id) {return !same(record(id),saved.profiles.find(p=>p.id===id));}
 return {
  entry,record,dirty,
  snapshot:()=>clone(saved),
  revisionsFor(request){const id=request.profile?.id||request.id,op=request.operation,keys=op==='save_core'?['core']:op==='save_access'?['control']:op==='set_enabled'?['active']:op==='activate_profile'?['profile:'+id,'active']:['profile:'+id];return Object.fromEntries(keys.map(key=>[key,saved.revisions?.[key]??'absent']));},
  profiles:()=>[...saved.profiles.map(p=>drafts.get(p.id)?.record||p),...[...drafts.values()].map(d=>d.record).filter(p=>!saved.profiles.some(old=>old.id===p.id))],
  add,
  removeLocal(id){if(saved.profiles.some(p=>p.id===id))throw new Error(_('Saved profiles must be deleted through the server.'));drafts.delete(id);},
  core:()=>clone(core), setCore:value=>{core=clone(value);},
  coreDirty:()=>!same(core,saved.core),
  access:()=>clone(access), setAccess:value=>{access={...clone(accessDefaults),...clone(value)};},
  accessDirty:()=>!same(access,{...clone(accessDefaults),...saved.control}),
  anyDirty(){return this.coreDirty()||this.accessDirty()||this.profiles().some(p=>dirty(p.id));},
  coreChanged(id){const old=saved.profiles.find(p=>p.id===id),next=record(id);if(!old)return true;const a=clone(old),b=clone(next);delete a.label;delete b.label;try{if(a.native)a.native=JSON.parse(a.native);if(b.native)b.native=JSON.parse(b.native);}catch(_){}return !same(a,b);},
  accept(next, id, accessSaved=false, coreSaved=false) {
   if(!next || next.error || !Array.isArray(next.profiles))throw new Error(next?.error||_('Invalid client response.'));
   if(id) {
    const current=drafts.get(id),server=next.profiles.find(p=>p.id===id);
    if(current&&server){Object.keys(current.record).forEach(key=>delete current.record[key]);Object.assign(current.record,clone(server));current.model?.markSaved();}
    else if(!server)drafts.delete(id);
   }
   // Other profile, core and access drafts survive every independent save operation.
   const previous=saved,merged=clone(next);
   if(!coreSaved)merged.core=clone(previous.core);
   if(!accessSaved)merged.control=clone(previous.control);
   merged.revisions={...next.revisions};
   for(const key of ['core','control'])if(!(key==='core'?coreSaved:accessSaved))merged.revisions[key]=previous.revisions?.[key];
   merged.profiles=next.profiles.map(p=>drafts.has(p.id)&&p.id!==id?(previous.profiles.find(old=>old.id===p.id)||p):p);
   for(const p of merged.profiles)if(drafts.has(p.id)&&p.id!==id)merged.revisions['profile:'+p.id]=previous.revisions?.['profile:'+p.id];
   saved=merged;if(coreSaved)core=clone(next.core);if(accessSaved)access={...clone(accessDefaults),...clone(next.control)};
  }
 };
}
return baseclass.extend({create,clone,same,accessDefaults});
