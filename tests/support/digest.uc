/* Test-only portable digest fallback for CI ucode built without OpenSSL. */
import { mkstemp } from 'fs';
function digest(kind,value) {
 const input=mkstemp(),output=mkstemp();input.write(value);input.seek(0);
 const status=system(kind+'sum </proc/self/fd/'+input.fileno()+' >/proc/self/fd/'+output.fileno());
 if(status)die('Digest fixture failed');output.seek(0);const result=split(output.read(256),' ')[0];input.close();output.close();return result;
}
export function sha256(value) { return digest('sha256',value); };
export function md5(value) { return digest('md5',value); };
