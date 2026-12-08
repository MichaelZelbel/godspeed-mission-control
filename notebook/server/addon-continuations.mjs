import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {atomic} from '../core/records/store.mjs';
import {jobScopeKey,sameJobScope} from '../shared/addon-routes.mjs';
import {validJobId,validJobPhase,validJobScope} from '../shared/addon-wire.mjs';

export function scopedAction(page,scope,command){
  const part=page?.parts.find(p=>p.id===scope.part);
  // A step of a steps part runs the action it declares; the caller names which one.
  if(part?.kind==='steps'&&scope.file===undefined)return command!==undefined&&part.steps.some(step=>step.action===command)?{action:command}:undefined;
  if(part?.kind==='files'){
    return part.files.find(file=>file.id===scope.file)?.actions.find(action=>action.id===scope.fileAction);
  }
  // An app board runs any action it declares; the caller names which one.
  if(scope.file===undefined&&part?.kind==='app-board'&&typeof command==='string'&&
     Object.values(part.actions).includes(command))return {action:command};
  if(scope.file===undefined&&part?.action)return part;
}

export const listedJob=(page,scope)=>page?.jobs?.find(entry=>sameJobScope(entry,scope))?.job??null;

const attemptPrefix='notebook-';
export const reservedAttempt=job=>job.startsWith(attemptPrefix)&&validJobPhase(job.slice(attemptPrefix.length));

const settled=reply=>reply?.state==='done'||reply?.state==='failed';
const unavailable=()=>fail(503,'The add-on could not confirm this job yet.');
const missing=()=>fail(404,'That job is no longer listed.');
const stale=()=>fail(409,'This job has moved on. Check its current status.');
function fail(status,message){throw Object.assign(new Error(message),{status});}

export class AddonContinuations{
  constructor(store,notebook){
    this.store=store;
    this.notebook=notebook;
    this.dir=path.join(store.state,'addon-continuations');
    this.dispatches=new Map();
  }
  file(addon,page,scope){
    const key=createHash('sha256').update(jobScopeKey(addon,page,scope)).digest('hex');
    return path.join(this.dir,key+'.json');
  }
  read(file){
    try{
      const record=JSON.parse(fs.readFileSync(file,'utf8'));
      if(record?.format!==1||typeof record.addon!=='string'||typeof record.page!=='string'||
         typeof record.version!=='string'||!validJobScope(record.scope)||!validJobId(record.job)||!validJobPhase(record.phase)){
        throw Error('Invalid add-on continuation record.');
      }
      return record;
    }catch(error){
      if(error.code==='ENOENT')return;
      console.error('Cannot read add-on continuation '+path.basename(file)+': '+error.name);
      unavailable();
    }
  }
  records(addon,page){
    let names;
    try{names=fs.readdirSync(this.dir);}
    catch(error){if(error.code==='ENOENT')return [];throw error;}
    const records=[];
    for(const name of names){
      if(!/^[0-9a-f]{64}\.json$/.test(name))continue;
      const file=path.join(this.dir,name);
      let record;
      try{record=this.read(file);}
      catch(error){if(error.status===503)continue;throw error;}
      if(record&&(!addon||record.addon===addon)&&(!page||record.page===page))records.push({file,record});
    }
    return records;
  }
  async retireInstallations(addon){
    for(const {file,record} of this.records(addon)){
      if(record.revision!==this.revision(record.addon))await this.replace(file,record);
    }
  }
  async retireScopes(records,page,revision){
    for(const {file,record} of records){
      const {scope,job,previous,claimed}=record;
      const action=scopedAction(page,scope),current=listedJob(page,scope);
      if(!this.matches(record,{revision,action})||current!==job&&(claimed||current!==previous)){
        await this.replace(file,record);
      }
    }
  }
  async replace(file,before,after){
    return this.store.withLockAsync(()=>{
      if(this.read(file)?.version!==before?.version)return false;
      if(after){
        fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
        atomic(file,JSON.stringify({...after,version:randomUUID()}),{mode:0o600});
      }else if(before)fs.unlinkSync(file);
      return true;
    });
  }
  share(operation,run){
    const running=this.dispatches.get(operation);
    if(running)return running;
    const pending=run().finally(()=>this.dispatches.delete(operation));
    this.dispatches.set(operation,pending);
    return pending;
  }
  revision(addon){
    const installed=this.notebook.installed(addon);
    return installed&&this.notebook.revision(installed);
  }
  async inspect(addon,pageId,scope){
    const revision=this.revision(addon);
    const page=revision&&await this.notebook.page(addon,pageId,{strict:true});
    if(this.revision(addon)!==revision)unavailable();
    return {revision,action:scopedAction(page,scope),current:listedJob(page,scope)};
  }
  matches(record,{revision,action}){
    return action?.continuable===true&&record.revision===revision&&record.command===action.action&&
      record.confirmed===(action.confirm===true);
  }
  options(record){
    return {managed:true,revision:record.revision,expectedJob:record.job};
  }
  async status(addon,job,revision){
    const reply=await this.notebook.job(addon,job,{managed:true,revision,expectedJob:job});
    if(!reply||this.revision(addon)!==revision)unavailable();
    return reply;
  }
  async currentReply(addon,job,revision){
    const reply=await this.status(addon,job,revision);
    if(reply.state==='ask')unavailable();
    return reply;
  }
  publish(record,reply){
    return settled(reply)?reply:{...reply,job:record.job,phase:record.phase};
  }
  async start(addon,page,scope,input,values){
    const file=this.file(addon,page,scope);
    for(;;){
      const record=this.read(file);
      const live=await this.inspect(addon,page,scope);
      if(record&&!this.matches(record,live)){
        if(!await this.replace(file,record))continue;
        if(live.current===record.job)stale();
        continue;
      }
      const {action,current,revision}=live;
      if(!action?.continuable)missing();
      if(input.action!==undefined&&action.action!==input.action)stale();
      if(action.confirm&&input.confirmed!==true)fail(400,'Confirm this action first.');
      if(action.kind==='choice'&&!action.choices.some(choice=>choice.id===values?.choice))fail(400,'Pick one of the listed choices.');
      if(record){
        if(current===record.job){
          const reply=await this.observe(addon,page,scope,record.job);
          if(!settled(reply)||input.previous!==record.job)return reply;
          continue;
        }
        if(record.claimed||current!==record.previous){
          await this.replace(file,record);
          continue;
        }
        if(input.previous!==record.previous)stale();
        return this.launch(file,record);
      }
      if(current){
        const reply=await this.status(addon,current,revision);
        if(reply.state==='ask')unavailable();
        if(input.previous!==current||!settled(reply))return reply;
      }else if(input.previous!==null)stale();
      const {notebookJob,confirmed,...inputs}=values??{};
      const reserved={format:1,addon,page,scope,revision,command:action.action,inputs,
        confirmed:action.confirm===true,previous:current,job:attemptPrefix+randomUUID(),phase:randomUUID()};
      if(await this.replace(file,undefined,reserved))return this.launch(file,reserved);
    }
  }
  launch(file,{job}){
    return this.share(job,async()=>{
      const record=this.read(file);
      if(record?.job!==job)stale();
      const {addon,page,scope,previous}=record;
      const live=await this.inspect(addon,page,scope);
      if(!this.matches(record,live)){
        await this.replace(file,record);
        missing();
      }
      if(live.current===job)return this.observe(addon,page,scope,job);
      if(live.current!==previous||record.claimed){
        await this.replace(file,record);
        if(live.current)return this.currentReply(addon,live.current,live.revision);
        stale();
      }
      if(this.read(file)?.version!==record.version)stale();
      const reply=await this.notebook.action(addon,record.command,{
        ...record.inputs,confirmed:record.confirmed,notebookJob:{page,...scope,previous,attempt:job},
      },this.options(record));
      if(this.revision(addon)!==record.revision)unavailable();
      if(reply&&settled(reply)){
        await this.replace(file,record);
        return reply;
      }
      // The listing is authoritative even when the command's acknowledgement was lost.
      const after=await this.inspect(addon,page,scope);
      if(!this.matches(record,after)){
        await this.replace(file,record);
        missing();
      }
      if(after.current===job){
        const claimed={...record,claimed:true};
        if(reply&&await this.replace(file,record,claimed))return this.publish(claimed,reply);
        return this.observe(addon,page,scope,job);
      }
      if(after.current&&after.current!==previous){
        await this.replace(file,record);
        return this.currentReply(addon,after.current,after.revision);
      }
      unavailable();
    });
  }
  async observe(addon,page,scope,job,request){
    const file=this.file(addon,page,scope);
    for(;;){
      const record=this.read(file);
      const live=await this.inspect(addon,page,scope);
      if(record&&(!this.matches(record,live)||record.claimed&&live.current!==record.job)){
        if(!await this.replace(file,record))continue;
        if(record.job===job)missing();
        continue;
      }
      if(!live.action?.continuable)missing();
      if(live.current!==job){
        if(record?.job===job)unavailable();
        missing();
      }
      const reply=await this.status(addon,job,live.revision);
      if(this.read(file)?.version!==record?.version)continue;
      if(settled(reply)){
        if(record?.job===job&&!await this.replace(file,record))continue;
        return reply;
      }
      if(record?.job!==job)unavailable();
      if(record.answered&&reply.state==='ask')unavailable();
      if(request&&(!validJobPhase(request.phase)||request.phase!==record.phase)){
        const prior=record.answered;
        if(prior&&request.phase===prior.phase&&request.kind==='answer'&&request.answer===prior.answer){
          return this.publish(record,reply);
        }
        stale();
      }
      if(record.intent){
        if(request&&(request.kind!==record.intent.kind||request.answer!==record.intent.answer))stale();
        return record.intent.applied?this.publish(record,reply):this.apply(file,record);
      }
      if(!request){
        if(!record.claimed&&!await this.replace(file,record,{...record,claimed:true}))continue;
        return this.publish(record,reply);
      }
      if(request.kind==='answer'){
        if(reply.state!=='ask'||record.answered)stale();
        if(typeof request.answer!=='string'||!request.answer.trim()||
           reply.choices?.length&&!reply.choices.some(choice=>choice.id===request.answer)){
          fail(400,'Choose a listed answer or enter an answer to the question.');
        }
      }
      const intent={...request,operation:randomUUID()};
      const next={...record,claimed:true,intent};
      if(await this.replace(file,record,next))return this.apply(file,next);
    }
  }
  apply(file,{intent}){
    return this.share(intent.operation,async()=>{
      const record=this.read(file);
      if(record?.intent?.operation!==intent.operation)stale();
      const {addon,page,scope,job}=record;
      const live=await this.inspect(addon,page,scope);
      if(!this.matches(record,live)||live.current!==job){
        await this.replace(file,record);
        missing();
      }
      if(this.read(file)?.version!==record.version)stale();
      const reply=intent.kind==='answer'
        ?await this.notebook.action(addon,record.command,{
          ...record.inputs,confirmed:record.confirmed,answer:intent.answer,
          notebookJob:{page,...scope,resume:{job,operation:intent.operation}},
        },this.options(record))
        :await this.notebook.job(addon,job,{...this.options(record),stop:true,operation:intent.operation});
      if(!reply||this.revision(addon)!==record.revision)unavailable();
      if(settled(reply)){
        await this.replace(file,record);
        return reply;
      }
      if(reply.state!=='working')unavailable();
      if(intent.kind==='stop'){
        const stopping={...record,intent:{...intent,applied:true}};
        if(!await this.replace(file,record,stopping))stale();
        return this.publish(stopping,reply);
      }
      const resumed={...record,intent:undefined,answered:intent,phase:randomUUID()};
      if(!await this.replace(file,record,resumed))stale();
      return this.publish(resumed,reply);
    });
  }
}
