#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { cursor } from 'uci';
import { policyFor, profiles } from 'policy';
import { effectiveCursor, activeProfile, readProfile } from 'profile_model';
const uci = cursor(getenv('HP_UCI_CONF_DIR'), getenv('HP_UCI_SAVE_DIR'));
uci.load('homeproxy');
function preview(profile,parameters) {
 if(!uci.get('homeproxy','config','active_policy'))return policyFor(uci,profile,parameters);
 const active=activeProfile(uci);
 const id=profile==='custom'?(active.template==='custom'?active.id:'profile_custom'):'preset_'+profile;
 return policyFor(effectiveCursor(uci,readProfile(uci,id)),profile,parameters);
}
try {
 const parameters = ARGV[1] ? json(ARGV[1]) : {};
 if (ARGV[0] === 'all') {
  const catalog = {};
  for (let profile in profiles) {
   try { catalog[profile] = preview(profile, parameters); }
   catch(e) { catalog[profile] = { error: '' + e }; }
  }
  print(sprintf('%J', catalog));
 } else print(sprintf('%J', preview(ARGV[0], parameters)));
}
catch (e) { print(sprintf('%J', { error: '' + e })); exit(1); }
