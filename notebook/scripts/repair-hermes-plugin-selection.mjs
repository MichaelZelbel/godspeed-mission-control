import fs from 'node:fs';
import path from 'node:path';
import {editPluginSelection,publishHermesConfig,withHermesConfigLock} from '../core/hermes-config.mjs';
import {atomic} from '../core/records/store.mjs';

const [home,backupDir]=process.argv.slice(2);
const file=path.join(home,'config.yaml');
if(fs.existsSync(home))withHermesConfigLock(file,()=>{
 let original;
 try{ original=fs.readFileSync(file); }
 catch(error){ if(error.code==='ENOENT')return;throw error; }
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(original);
 const repaired=editPluginSelection(text).text;
 if(repaired!==text){
  if(backupDir){
   const backup=path.join(backupDir,'hermes-config-before-repair.yaml');
   atomic(backup,original,{mode:0o600,expected:null});
   if(!fs.readFileSync(backup).equals(original))throw Error('The pre-upgrade Hermes configuration copy could not be verified.');
   console.error(`Hermes configuration before repair: ${backup}. Keep this copy private. To recover the earlier configuration, compare it with ${file} and keep any changes made since the upgrade began.`);
  }
  publishHermesConfig(file,repaired,original);
 }
});
