import {readfile} from 'fs';
export function connect() { return { call: (object, method, args) => {
 if(object==='service'){
  if(args?.name==='homeproxy'){
   const up=getenv('SFO_TEST_HOMEPROXY_RUNNING')==='1';
   return {homeproxy:{instances:{'sing-box-c':{running:up},'sing-box-s':{running:false}}}};
  }
  const state=split(trim(readfile(getenv('SFO_TEST_RUNTIME') || '/nonexistent') || '0 0'),' ');
  return {sfo:{instances:{'sing-box-c':{running:state[0]==='1'},'sing-box-s':{running:state[1]==='1'}}}};
 }
 if(object==='network.interface' && method==='dump')
  return {interface:[{interface:'wan',up:true,'dns-server':['192.0.2.53'],route:[{target:'0.0.0.0'}]}]};
 return {'dns-server':['192.0.2.53'],'ipv4-address':[{address:'127.0.0.1'}]};
} }; };
