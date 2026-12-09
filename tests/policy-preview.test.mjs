import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPolicyUI } from './support/policy-ui.mjs';
const policyUI = loadPolicyUI();
const baseline = { route: { rules: [], final: 'direct-out' }, dns: { servers: [], final: 'default-dns' } };

test('local structure checks reject unusable shapes while preserving unknown native fields', () => {
 for (const empty of ['', '  ', null]) assert.equal(policyUI.validate('',empty), 'Enter the native policy JSON.');
 assert.equal(policyUI.validate('',JSON.stringify({...baseline,route:{...baseline.route,arbitrary_native_field:true}})),true);
 for (const bad of [null,[],{...baseline,outbounds:[]},{...baseline,dns:{final:42}},{...baseline,http_clients:{}},{...baseline,route:{...baseline.route,rule_set:[null]}},{...baseline,route:{...baseline.route,rules:[null]}}])
  assert.notEqual(policyUI.validate('',JSON.stringify(bad)),true);
});
test('matching explanations preserve logical relationships and disclose unknown conditions', () => {
 const condition={type:'logical',mode:'or',rules:[{rule_set:'cn-domain'},{type:'logical',mode:'and',rules:[{domain_suffix:['example.test']},{network:'tcp',port:443}]}]};
 const summary=policyUI.describeMatch(condition);
 assert.match(summary,/Any of/); assert.match(summary,/All of/); assert.match(summary,/Rule set: cn-domain/); assert.match(summary,/Destination port: 443/);
 assert.match(policyUI.describeMatch({domain:['test'],new_native_match:true,invert:true}),/Does not match.*Other native conditions/);
 assert.doesNotMatch(policyUI.describeMatch({domain:['a.test'],domain_suffix:['b.test']}),/All of/);
});
test('late preview responses and failures cannot replace newer DNS drafts', async () => {
 const pending=[], accepted=[],errors=[];
 const controller=policyUI.latestPreview((...args)=>new Promise((resolve,reject)=>pending.push({args,resolve,reject})),p=>accepted.push(p),e=>errors.push(e));
 const a=controller.load('global',{dns_server:'1.1.1.1'});
 controller.invalidate(); // The input changed, but debounce has not started the next fetch.
 pending[0].resolve({policy:{id:'old'}}); assert.equal(await a,null); assert.deepEqual(accepted,[]);
 const b=controller.load('global',{dns_server:'8.8.8.8'}), c=controller.load('global',{dns_server:'9.9.9.9'});
 pending[2].resolve({policy:{id:'new'}}); await c;
 pending[1].reject(new Error('old network error')); await b;
 assert.deepEqual(accepted,[{id:'new'}]); assert.deepEqual(errors,[]);
 const d=controller.load('global',{}); pending[3].resolve({error:'Invalid DNS server address'}); await d;
 assert.equal(errors[0].message,'Invalid DNS server address');
});
