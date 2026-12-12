#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { cursor } from 'uci';
import { applyPatch } from 'config_patch';
const applied=cursor(ARGV[0],ARGV[3]),original=cursor(ARGV[1],ARGV[3]),latest=cursor(ARGV[2],ARGV[3]);
applyPatch(applied,original,latest,['homeproxy','policy_profile','node']);
if(!latest.commit('homeproxy'))die('Unable to restore affected configuration');
