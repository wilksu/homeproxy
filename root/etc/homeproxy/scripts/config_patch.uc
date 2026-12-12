/* SPDX-License-Identifier: GPL-2.0-only */
/* Apply only changed options; never replace unrelated sections during rebase/rollback. */
import { sections, section } from 'config_state';
import { same } from 'profile_model';
export function applyPatch(before,after,target,kinds,allowed) {
 const ids={};for(let kind in kinds) {
  for(let id in keys(sections(before,kind)))ids[id]=true;
  for(let id in keys(sections(after,kind)))ids[id]=true;
 }
 let changed=false;
 for(let id in keys(ids)) {
  if(allowed && !allowed(id))continue;
  const a=section(before,id),b=section(after,id),current=section(target,id);
  if(same(a,b))continue;
  if(!a || !b || a['.type']!==b['.type']) {
   if(!same(current,a))die('Configuration changed in '+id);
   target.delete('homeproxy',id);
   if(b){target.set('homeproxy',id,b['.type']);for(let key in keys(b))if(key!=='.type')target.set('homeproxy',id,key,b[key]);}
  } else {
   if(current?.['.type']!==a['.type'])die('Configuration changed in '+id);
   const options={};for(let key in [...keys(a),...keys(b)])if(key!=='.type')options[key]=true;
   for(let key in keys(options))if(!same(a[key],b[key])) {
    if(!same(current[key],a[key]))die('Configuration changed in '+id+'.'+key);
    if(b[key]===null)target.delete('homeproxy',id,key);else target.set('homeproxy',id,key,b[key]);
   }
  }
  changed=true;
 }
 return changed;
};
