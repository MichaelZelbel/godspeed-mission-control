import {fileURLToPath} from 'node:url';
import {runChild} from '../child-process.mjs';
import {NO_AI_CONNECT} from '../no-ai.mjs';
import {hasAI} from './remember-job.mjs';

const PROGRAM=fileURLToPath(new URL('../../scripts/day-log.mjs',import.meta.url));
// The same program, in its own process, that the Hermes routine runs. With no AI connected it exits 0
// having written nothing. Its output is never put in the message: stderr may hold credentials.
export async function runDayLogJob({store,run=runChild,connected=hasAI(store.root)}){
  if(!connected)throw new Error(NO_AI_CONNECT);
  let result;
  try{result=await run(process.execPath,[PROGRAM],{cwd:store.root,env:{...process.env,GODSPEED_WORKSPACE:store.root,GODSPEED_ROOT:store.root,GODSPEED_DIR:store.root,GODSPEED_SCHEDULED_RUN:'1'},timeoutMs:900000,maxBytes:1024*1024});}
  catch{throw new Error('The nightly day log could not finish.');}
  if(result?.code!==0)throw new Error('The nightly day log could not finish.');
  return {verified:true,silent:true};
}
