#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { open } from 'fs';
import { cursor } from 'uci';
import { applyPatch } from 'config_patch';
import { checkPending, section } from 'config_state';
import { same, activeProfile, validateProfileNodes } from 'profile_model';
import { nodeModel, nodeDependencies } from 'node_model';
import { getTime, RUN_DIR } from 'sfo';

function logMsg(msg) {
 try {
  const f = open(RUN_DIR + '/sfo.log', 'a');
  if (f) { f.write(getTime() + ' [SUBSCRIBE] ' + msg + '\n'); f.close(); }
 } catch (e) {}
 warn(msg + '\n');
}

function restoreGroup(target, saved) {
 for (let id in keys(saved)) {
  target.delete('sfo', id);
  const s = saved[id];
  if (s) {
   target.set('sfo', id, s['.type']);
   for (let k in keys(s)) if (k !== '.type') target.set('sfo', id, k, s[k]);
  }
 }
}

const original = cursor(ARGV[0], ARGV[3]), fetched = cursor(ARGV[1], ARGV[3]), latest = cursor(ARGV[2], ARGV[3]);
if (!same(section(original, 'subscription'), section(latest, 'subscription')))
 die('Subscription settings changed during fetch; retry');
checkPending(cursor(), { operation: 'subscription' }, latest);

let changed = applyPatch(original, fetched, latest, ['sfo'], id => id === 'subscription');

const groupOf = {}, groups = [], groupSeen = {};
for (let store in [original, fetched]) {
 store.foreach('sfo', 'node', r => {
  const gh = r.grouphash;
  if (!gh) return;
  groupOf[r['.name']] = gh;
  if (!groupSeen[gh]) { groupSeen[gh] = true; push(groups, gh); }
 });
}

let applied = 0;
const rejected = [];
for (let gh in groups) {
 const ids = [];
 for (let id in keys(groupOf)) if (groupOf[id] === gh) push(ids, id);
 let hasDiff = false;
 for (let id in ids) if (!same(section(original, id), section(fetched, id))) { hasDiff = true; break; }
 if (!hasDiff) continue;

 const saved = {}, groupRemoved = {};
 for (let id in ids) {
  saved[id] = section(latest, id);
  if (section(original, id) && !section(fetched, id)) groupRemoved[id] = true;
 }
 try {
  const groupChanged = applyPatch(original, fetched, latest, ['node'], id => groupOf[id] === gh);
  const model = nodeModel(latest);
  latest.foreach('sfo', 'node', r => {
   for (let dep in nodeDependencies(r))
    if (groupRemoved[dep]) die('Surviving node references a removed node: ' + r['.name'] + ' -> ' + dep);
   if (groupOf[r['.name']] === gh && !same(saved[r['.name']], section(latest, r['.name'])))
    model.validate(r['.name']);
  });
  const active = activeProfile(latest);
  if (active.template === 'custom' || active.main_node !== 'nil') validateProfileNodes(latest, active);
  if (groupChanged) changed = true;
  applied++;
 } catch (e) {
  restoreGroup(latest, saved);
  logMsg(sprintf('Subscription %s rejected: %s', gh, '' + e));
  push(rejected, '' + e);
 }
}

if (applied === 0 && length(rejected) > 0) die(rejected[0]);
if (!latest.commit('sfo')) die('Unable to commit merged nodes');
print(changed ? '1' : '0');
