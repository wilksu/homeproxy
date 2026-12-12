#!/usr/bin/ucode
/* SPDX-License-Identifier: GPL-2.0-only */
import { cursor } from 'uci';
const uci = cursor(getenv('HP_UCI_CONF_DIR'), getenv('HP_UCI_SAVE_DIR'));
if (uci.get('homeproxy', 'config', 'schema_version') !== '2')
 die('HomeProxy native policies require a fresh configuration. Back up /etc/config/homeproxy and reinstall the default configuration.');

import { initializeProfiles } from 'profile_model';
uci.load('homeproxy');
initializeProfiles(uci);
