#!/usr/bin/ucode
import { cursor } from 'uci';
import { coreConfig } from 'profile_model';
const c=coreConfig(cursor(getenv('SFO_UCI_CONF_DIR'),getenv('SFO_UCI_SAVE_DIR')));
if(!(ARGV[0] in ['proxy_mode','ipv6_support']))die('Invalid runtime value');
print(c[ARGV[0]]);
