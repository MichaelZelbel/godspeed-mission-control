#!/usr/bin/env node
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runChild} from '../core/child-process.mjs';
import {Store,NIGHTLY_LOCK_WAIT_MS} from '../core/records/store.mjs';
import {hasNotebookNote} from '../core/notebook-note.mjs';
import {runDayLog} from '../core/day-log.mjs';
import {assistantConfiguration} from '../core/running-notebook.mjs';

const root=process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT||process.cwd();
const model=fileURLToPath(new URL('../bin/godspeed-model.mjs',import.meta.url));

const configuredModel=(root,env=process.env)=>{const {assistantFile,providerFile}=assistantConfiguration(root,{env});return !!assistantFile||fs.existsSync(providerFile);};
const modelStatus=result=>{try{const status=JSON.parse(result.stdout);return status&&typeof status==='object'?status:null;}catch{return null;}};
export const resultExitCode=result=>result.skipped||result.success?0:1;

// The nightly day log: with no AI connected, or no notebook, it exits 0 as skipped and sends nothing.
export async function main({root:workspace=root,modelCommand=model}={}){
 const check=await runChild(process.execPath,[modelCommand,'--workspace',workspace,'--check'],{cwd:workspace,env:process.env,timeoutMs:60000,maxBytes:65536});
 if(check.code===0&&modelStatus(check)?.configured===false)return {skipped:true,reason:'no-ai'};
 if(check.code!==0){if(!configuredModel(workspace))return {skipped:true,reason:'no-ai'};throw Error('The configured Godspeed model could not be checked');}
 if(!hasNotebookNote(workspace))return {skipped:true,reason:'no-notebook'};
 const store=new Store(workspace,{waitMs:NIGHTLY_LOCK_WAIT_MS});
 const request=async input=>{const result=await runChild(process.execPath,[modelCommand,'--workspace',workspace],{cwd:workspace,env:process.env,input:JSON.stringify(input),timeoutMs:245000,maxBytes:1024*1024});if(result.code!==0)throw Error('model failed');return JSON.parse(result.stdout);};
 return runDayLog({root:workspace,store,model:request});
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().then(result=>{process.exitCode=resultExitCode(result);}).catch(()=>{process.exitCode=1;});
