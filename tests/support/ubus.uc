import {readfile} from 'fs';
export function connect() { return { call: (object, method, args) => {
 if(object==='service'){
  const state=split(trim(readfile(getenv('HP_TEST_RUNTIME') || '/nonexistent') || '0 0'),' ');
  return {homeproxy:{instances:{'sing-box-c':{running:state[0]==='1'},'sing-box-s':{running:state[1]==='1'}}}};
 }
 return {'dns-server':['192.0.2.53'],'ipv4-address':[{address:'127.0.0.1'}]};
} }; };
