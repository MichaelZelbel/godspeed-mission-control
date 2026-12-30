// The installer's call (install-native-notebook.sh): the command in the account's own ~/.local/bin,
// beside godspeed-update, on install and on every update. Never stops an install.
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {installCommand,COMMAND_NAME} from '../core/notebook-command.mjs';
const root=path.resolve(process.argv[2]||''),folder=process.argv[3]||path.join(os.homedir(),'.local','bin');
const kit=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
try{
 const result=installCommand({folder,root,kit,node:process.execPath});
 if(result.state==='kept')console.error('The command '+COMMAND_NAME+' on this computer is '+(result.own?"another installation's":'not Godspeed\'s')+', so it was left as it is. This installation runs it with: GODSPEED_WORKSPACE='+JSON.stringify(root)+' '+JSON.stringify(process.execPath)+' '+JSON.stringify(path.join(kit,'notebook','bin','godspeed.mjs')));
}catch(error){console.error('The command '+COMMAND_NAME+' could not be written: '+error.message);}
