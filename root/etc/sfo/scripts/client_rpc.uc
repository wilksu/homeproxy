/* SPDX-License-Identifier: GPL-2.0-only */
import { mkstemp } from 'fs';
export function clientRequest(request) {
 if(!(request?.operation in ['get','status','save_core','save_access','save_profile','activate_profile','delete_profile','delete_nodes','set_enabled']))return {error:'Unknown client operation'};
 const input=mkstemp(),output=mkstemp(),error=mkstemp();
 input.write(sprintf('%J',request));input.seek(0);
 const command=request.operation in ['get','status'] ? 'ucode /etc/sfo/scripts/profile_command.uc '+request.operation : '/etc/sfo/scripts/client_transaction.sh';
 const status=system(command+' </proc/self/fd/'+input.fileno()+' >/proc/self/fd/'+output.fileno()+' 2>/proc/self/fd/'+error.fileno(),120000);
 output.seek(0);const content=output.read(1048577);input.close();output.close();error.close();
 if(length(content)>1048576)return {error:'Client response is too large'};
 try {const result=json(content);if(type(result)==='object' && (!status||result.error))return result;}catch(e){}
 return {error:'Unable to update SFO. Check the SFO log.'};
};
