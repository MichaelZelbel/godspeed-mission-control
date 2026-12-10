#!/usr/bin/env node
// godspeed-brief-option: answers a morning brief's option from Godspeed's own record (core/brief-options.mjs).
//
//   match   The owner's message on standard input. When it is a number (or a button) of the newest brief's
//           options, the answer is recorded (brief_answers) and {"matched":true,"words":"..."} is printed:
//           the words the chat AI gets instead of the message. Any other message prints {"matched":false}
//           and records nothing. A failure exits non-zero and records nothing, and the message goes on as written.
//
// The Telegram add-on (assistant-files/godspeed-reply/brief_options.py) runs it; the notebook's chat calls the
// same functions directly.
import fs from 'node:fs';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {matchAnswer,recordAnswer} from '../core/brief-options.mjs';

const fail=error=>{process.stderr.write('Error: '+(error?.message||String(error))+'\n');process.exit(1);};
process.on('uncaughtException',fail);process.on('unhandledRejection',fail);
const args=process.argv.slice(2),option=name=>{const at=args.indexOf(name);return at<0?undefined:args[at+1];};
const root=option('--godspeed')||process.env.GODSPEED_WORKSPACE,verb=args[0];
if(verb!=='match')throw Error('godspeed-brief-option match --godspeed <folder>   (the message on standard input)');
if(!root)throw Error('Say which mission control folder: --godspeed <folder>.');
if(process.env.GODSPEED_SCHEDULED_RUN)throw Error('A scheduled run cannot answer a brief.');
const store=new Store(root,{device:machineDevice(root).id});
const zone=store.get('settings','installation')?.timezone||undefined;
const found=matchAnswer(fs.readFileSync(0,'utf8'),{root,zone});
if(!found)process.stdout.write(JSON.stringify({matched:false})+'\n');
else{
 recordAnswer(store,{day:found.day,option:found.option,via:found.via});
 process.stdout.write(JSON.stringify({matched:true,day:found.day,option:found.option,words:found.words})+'\n');
}
