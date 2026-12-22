import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runChild} from '../child-process.mjs';
import {NO_AI_CONNECT} from '../no-ai.mjs';
import {assistantConfiguration} from '../running-notebook.mjs';
import {RUN_LIMIT_MS} from '../memory-daily.mjs';

const PROGRAM=fileURLToPath(new URL('../../scripts/memory-daily.mjs',import.meta.url));
// The same program, in its own process, that the Hermes routine runs. With no AI connected it exits 0
// having sent nothing. Its output is never put in the message: stderr may hold credentials.
export const hasAI=root=>{const {assistantFile,providerFile}=assistantConfiguration(root);return !!assistantFile||fs.existsSync(providerFile);};
// #1656: the program names why every piece failed as one of these codes on stdout; only these fixed sentences
// reach the message, never the program's own text.
const WHY={'too-large':'Remember what you said could not finish: what Godspeed knows did not fit into one request.','model-failed':'Remember what you said could not finish: the AI did not answer.','timed-out':'Remember what you said could not finish: the AI took too long.','unusable-answer':'Remember what you said could not finish: the AI answered in a way that could not be used.'};
const reasonSentence=stdout=>{try{return WHY[JSON.parse(String(stdout).trim().split(/\r?\n/).pop()).reason]||null;}catch{return null;}};
export async function runRememberWhatYouSaid({store,run=runChild,connected=hasAI(store.root)}){
  if(!connected)throw new Error(NO_AI_CONNECT);
  let result;
  try{result=await run(process.execPath,[PROGRAM],{cwd:store.root,env:{...process.env,GODSPEED_WORKSPACE:store.root,GODSPEED_ROOT:store.root,GODSPEED_DIR:store.root,GODSPEED_SCHEDULED_RUN:'1'},timeoutMs:RUN_LIMIT_MS,maxBytes:1024*1024});}
  catch{throw new Error('Remember what you said could not finish.');}
  if(result?.code!==0)throw new Error(reasonSentence(result?.stdout)||'Remember what you said could not finish.');
  return {verified:true,silent:true};
}
