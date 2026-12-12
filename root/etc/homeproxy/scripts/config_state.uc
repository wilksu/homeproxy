/* SPDX-License-Identifier: GPL-2.0-only */
/* Semantic, independent revisions and target-scoped UCI pending checks. */
import { sha256 } from 'digest';
import { HP_DIR } from 'homeproxy';
import { canonical, coreConfig, accessConfig, coreDefaults, activeProfile, nativeFor } from 'profile_model';

export function section(uci,id) {
 const raw=uci.get_all('homeproxy',id);if(!raw)return null;
 const value={};for(let key in keys(raw))if(key==='.type' || index(key,'.')!==0)value[key]=raw[key];
 return value;
};
export function sections(uci,kind) {
 const result={};uci.foreach('homeproxy',kind,r=>result[r['.name']]=section(uci,r['.name']));return result;
};
export function revision(value) { return sha256(sprintf('%J',canonical(value))); };
export function revisionFor(uci,key) {
 if(key==='core')return revision(coreConfig(uci));
 if(key==='control')return revision(accessConfig(uci));
 if(key==='active')return revision({id:uci.get('homeproxy','config','active_policy'),enabled:uci.get('homeproxy','config','enabled')});
 if(key==='nodes')return revision(sections(uci,'node'));
 if(key==='subscription')return revision(section(uci,'subscription'));
 if(index(key,'profile:')===0){const p=section(uci,substr(key,8));return p?revision(p):'absent';}
 die('Unknown revision scope');
};
export function revisions(uci) {
 const result={};for(let key in ['core','control','active','nodes','subscription'])result[key]=revisionFor(uci,key);
 uci.foreach('homeproxy','policy_profile',p=>result['profile:'+p['.name']]=revisionFor(uci,'profile:'+p['.name']));
 return result;
};
export function revisionKeys(request) {
 const op=request.operation,id=request.profile?.id || request.id;
 if(op==='save_core')return ['core'];
 if(op==='save_access')return ['control'];
 if(op==='set_enabled')return ['active'];
 if(op in ['save_profile','activate_profile','delete_profile'])return op==='activate_profile'?['profile:'+id,'active']:['profile:'+id];
 die('Unknown client operation');
};
export function checkRevision(uci,request) {
 for(let key in revisionKeys(request))if(type(request.revisions)!=='object' || request.revisions[key] !== revisionFor(uci,key))
  die('Configuration changed in '+key+'. Reload this section before saving.');
};
export function checkPending(uci,request,committed) {
 const changes=uci.changes('homeproxy')?.homeproxy || [];
 for(let change in changes) {
  const op=request.operation,id=request.profile?.id || request.id,s=change[1],key=change[2];
  const node=(uci.get('homeproxy',s) || committed?.get('homeproxy',s)) === 'node' || change[0]==='add' && key==='node';
  const conflict=op==='subscription' ? s==='subscription'||node :
   op==='save_core' ? s==='config' && (key===null || key in keys(coreDefaults)) :
   op==='save_access' ? s==='control' :
   op==='set_enabled' ? s==='config' && (key===null || key==='enabled') :
   s===id || op==='activate_profile' && s==='config' && (key===null || key==='active_policy');
  if(conflict)die('Save or discard pending changes in '+s+' first');
 }
};

// Resource preparation happens before locks and only for an operation that can apply it.
export function needsChinaResource(uci,request) {
 const active=activeProfile(uci),op=request.operation;
 if(op==='save_profile' && request.profile?.id!==active.id || op==='delete_profile' || op==='set_enabled' && request.enabled!==true)return false;
 const target=op==='activate_profile'?(request.profile || section(uci,request.id)):op==='save_profile'?request.profile:active;
 const bypass=op==='save_access'?request.control?.bypass_cn_traffic:uci.get('homeproxy','control','bypass_cn_traffic');
 if(bypass==='1' || target.template in ['bypass_mainland_china','proxy_mainland_china'])return true;
 return !!length(filter(nativeFor(uci,target).route.rule_set || [],r=>r.type==='local' && r.path===HP_DIR+'/resources/cn-ip/current/rules.srs'));
};
