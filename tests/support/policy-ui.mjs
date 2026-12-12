import fs from 'node:fs';
import { createElement } from './luci-form.mjs';
export function loadPolicyUI() {
 return new Function('baseclass', 'E', '_', fs.readFileSync('htdocs/luci-static/resources/homeproxy/policy.js', 'utf8'))(
  { extend: definition => definition }, createElement, value => value);
}

export function loadPolicyTables() {
 return new Function('baseclass', 'policyUI', 'E', '_', fs.readFileSync('htdocs/luci-static/resources/homeproxy/policy_tables.js', 'utf8'))(
  { extend: definition => definition }, loadPolicyUI(), createElement, value => value);
}

export function loadPolicyDraft() {
 return new Function('baseclass','policyUI','_',fs.readFileSync('htdocs/luci-static/resources/homeproxy/policy_draft.js','utf8'))(
  {extend: definition=>definition},loadPolicyUI(),value=>value);
}
export function loadPolicyEditor(deps={}) {
 return new Function('baseclass','form','ui','hp','policyDraft','policyTables','E','_',fs.readFileSync('htdocs/luci-static/resources/homeproxy/policy_editor.js','utf8'))(
  {extend: definition=>definition},deps.form||{},deps.ui||{},deps.hp||{},loadPolicyDraft(),loadPolicyTables(),createElement,value=>value);
}

export function loadProfileStore() {
 return new Function('baseclass','policyDraft','_',fs.readFileSync('htdocs/luci-static/resources/homeproxy/profile_store.js','utf8'))(
  {extend:definition=>definition},loadPolicyDraft(),value=>value);
}

export function loadPolicyTransfer(deps={}) {
 return new Function('baseclass','ui','policyDraft','E','_','crypto',fs.readFileSync('htdocs/luci-static/resources/homeproxy/policy_transfer.js','utf8'))(
  {extend:definition=>definition},deps.ui||{},loadPolicyDraft(),createElement,value=>value,deps.crypto||globalThis.crypto);
}
