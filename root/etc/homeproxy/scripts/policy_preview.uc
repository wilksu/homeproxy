#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { cursor } from 'uci';
import { policyFor, profiles } from 'policy';
const uci = cursor(getenv('HP_UCI_CONF_DIR'), getenv('HP_UCI_SAVE_DIR'));
uci.load('homeproxy');
try {
 const parameters = ARGV[1] ? json(ARGV[1]) : {};
 if (ARGV[0] === 'all') {
  const catalog = {};
  for (let profile in profiles) {
   try { catalog[profile] = policyFor(uci, profile, parameters); }
   catch(e) { catalog[profile] = { error: '' + e }; }
  }
  print(sprintf('%J', catalog));
 } else print(sprintf('%J', policyFor(uci, ARGV[0], parameters)));
}
catch (e) { print(sprintf('%J', { error: '' + e })); exit(1); }
