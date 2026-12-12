#!/usr/bin/ucode
import { cursor } from 'uci';
import { activeProfile, validateCore } from 'profile_model';
const p=activeProfile(cursor());const c=validateCore(p.core);
if(!(ARGV[0] in ['proxy_mode','ipv6_support']))die('Invalid runtime value');
print(c[ARGV[0]]);
