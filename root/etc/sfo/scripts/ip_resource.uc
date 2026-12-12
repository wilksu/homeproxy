#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
/* Only pure CIDR rule-sets may be used for unconditional kernel bypass. */
import { readfile, writefile } from 'fs';
const source = json(readfile(ARGV[0]));
const addresses = { ipv4: [], ipv6: [] };
for (let rule in source.rules || []) {
 for (let key in keys(rule)) if (key !== 'ip_cidr') die('China IP resource contains non-CIDR conditions');
 const cidrs = type(rule.ip_cidr) === 'string' ? [rule.ip_cidr] : rule.ip_cidr;
 if (type(cidrs) !== 'array') die('China IP resource must contain CIDR lists');
 for (let address in cidrs) {
  if (type(address) !== 'string' || !match(address, /^[0-9a-fA-F:.]+\/[0-9]+$/)) die('Invalid resource CIDR');
  push(index(address, ':') >= 0 ? addresses.ipv6 : addresses.ipv4, address);
 }
}
if (!length(addresses.ipv4)) die('China IP resource has no IPv4 addresses');
writefile(ARGV[1], sprintf('%J', addresses));
