import fs from 'node:fs';
import path from 'node:path';
import {mergePluginSelection} from '../core/hermes-config.mjs';
import {atomic} from '../core/records/store.mjs';

const file=path.join(process.argv[2],'config.yaml');
let text;
try{ text=fs.readFileSync(file,'utf8'); }
catch(error){ if(error.code==='ENOENT')process.exit(0);throw error; }
const repaired=mergePluginSelection(text);
if(repaired!==text){
 process.umask(0o077);
 atomic(file,repaired);
}
