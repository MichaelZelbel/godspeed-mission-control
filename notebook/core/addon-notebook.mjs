import {addonIdPattern as idPattern,addonJobPattern as jobPattern,jobScope} from '../shared/addon-routes.mjs';
import {isPeopleRecordId,peopleRowKeys,readPersonPresentation,projectPersonRow} from '../shared/addon-people.mts';
import {readActionReply,readDiscussions,validJobId,validJobScope} from '../shared/addon-wire.mjs';
import {visibleRows} from './visibility.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {folderOf,readAdded,runStep} from './addons-install.mjs';

// AN ADD-ON'S PAGES IN THE NOTEBOOK (#1182). An installed add-on whose catalog entry has a `pages`
// command answers it with JSON: {format:1, menu:{title,icon}, pages:[{id,title,intro,parts:[...]}]}. This
// file checks that answer. Page loads read it fresh and menu requests share a short-lived answer. `action` and `job` run the same program as `pages`; `changed`
// runs after a bound field was written. Only plain data reaches the screen: the add-on never
// supplies HTML or script, and the notebook decides which note a field is written to.
export const PART_KINDS=['steps','text','list','choice','note','people','action','files','app-board'];
const validId=value=>typeof value==='string'&&idPattern.test(value);
// The commit a fetched copy is at, read from its own .git without running anything: HEAD, or the branch it names.
// null when it cannot be told (not a git copy, a packed or unusual ref).
function headCommit(dir){
  try{
    const head=fs.readFileSync(path.join(dir,'.git','HEAD'),'utf8').trim();
    if(/^[0-9a-f]{40}$/.test(head))return head;
    const ref=/^ref: (refs\/[A-Za-z0-9._\/-]+)$/.exec(head)?.[1];
    if(!ref||ref.includes('..'))return null;
    const value=fs.readFileSync(path.join(dir,'.git',ref),'utf8').trim();
    return /^[0-9a-f]{40}$/.test(value)?value:null;
  }catch{return null;}
}
// An add-on is the files fetched when the person said yes (#1203, #1270). Files moved to another version since
// (a pull, a sync, a hand edit of the checkout) are new code the person has not agreed to: none of its commands
// runs and none of its pages shows until it is added again, which records the new commit.
const movedOn=(dir,record)=>{const head=record?.commit&&headCommit(dir);return !!head&&head!==record.commit;};
export const addonRevision=record=>record?JSON.stringify([record.commit,record.checked_at]):null;
export const PAGES_FAILED='This add-on did not say what its pages are, so it has none in the notebook.';
// A field's guide is what Godspeed knows about helping with that field. Add-ons write several
// sentences (what it is for, what to draw on, what never to write, the one question to ask); at 1000
// characters the last of them were cut off.
const GUIDE_LIMIT=4000;
const line=(value,limit=300)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,limit):'';
const block=(value,limit=8000)=>typeof value==='string'?value.slice(0,limit):'';
const list=value=>Array.isArray(value)?value:[];
const webUrl=value=>{
  const text=line(value,1000);
  if(!text)return '';
  try{return ['http:','https:'].includes(new URL(text).protocol)?text:'';}catch{return '';}
};

function uniqueEntries(value,key){
  const entries=list(value);
  const counts=new Map();
  for(const entry of entries)counts.set(entry?.[key],(counts.get(entry?.[key])||0)+1);
  return entries.filter(entry=>validId(entry?.[key])&&counts.get(entry[key])===1);
}

const localPath=value=>typeof value==='string'&&path.isAbsolute(value)&&!value.includes('\0');
function filesPart(raw){
  return {
    files:uniqueEntries(raw.files,'id').filter(file=>localPath(file.path)).map(file=>({
      id:file.id,title:line(file.title,120)||file.id,state:line(file.state),path:file.path,mediaType:line(file.mediaType,80),
      actions:uniqueEntries(file.actions,'id').filter(item=>validId(item.action)).map(item=>({
        id:item.id,title:line(item.title,120)||item.id,action:item.action,
        confirm:item.confirm===true||item.id==='drop'||item.action==='drop',
        ...(item.continuable===true?{continuable:true}:{}),
        ...(item.icon==='remove'?{icon:'remove'}:{}),
      })),
    })),
    uploads:uniqueEntries(raw.uploads,'kind').filter(item=>validId(item.action)).map(item=>({
      kind:item.kind,title:line(item.title,120)||item.kind,action:item.action,
    })),
    ...(localPath(raw.downloadAll?.path)&&line(raw.downloadAll.title,120)?{
      downloadAll:{path:raw.downloadAll.path,title:line(raw.downloadAll.title,120)},
    }:{}),
  };
}

// Saving goes only through `savePatch`, which receives the edited values alone: field values
// are cut to 8,000 characters for the page, so a full profile can never be rebuilt from them.
const APP_ACTIONS=['add','move','savePatch','remove','restore','talk','useText'];

function appBoardPart(raw){
  const files=filesPart(raw),apps=new Set();
  const photoIds=files.files.map(file=>file.id),listedPhotos=new Set(photoIds);
  const sections=uniqueEntries(raw.sections,'id').slice(0,8).map(section=>({
    id:section.id,title:line(section.title,120)||section.id,empty:line(section.empty,300),
    apps:uniqueEntries(section.apps,'id').filter(app=>{
      if(apps.has(app.id))return false;
      apps.add(app.id);return true;
    }).slice(0,100).map(app=>{
      const fields=new Set();
      return {
        id:app.id,name:line(app.name,120)||app.id,url:webUrl(app.url),source:line(app.source,120),
        assessment:{
          why:block(app.assessment?.why,1200),watch:block(app.assessment?.watch,1200),
          checked:app.assessment?.checked===true,source:line(app.assessment?.source,300),
        },
        fields:list(app.fields).slice(0,20).filter(field=>{
          if(!validId(field?.id)||fields.has(field.id))return false;
          fields.add(field.id);return true;
        }).map(field=>({
          id:field.id,label:line(field.label,120)||field.id,value:block(field.value),hint:line(field.hint,300),
          ...(['text','textarea'].includes(field.input)?{input:field.input}:{}),
          language:line(field.language,80),proposal:block(field.proposal),
          conversation:list(field.conversation).slice(-20).map(turn=>({
            role:turn?.role==='user'?'user':'assistant',text:block(turn?.text,2000),
          })).filter(turn=>turn.text.trim()),
        })),
        photoIds:(Array.isArray(app.photoIds)?app.photoIds:photoIds).filter(id=>listedPhotos.has(id)).slice(0,100),
        formatAdvice:block(app.formatAdvice,1200),
      };
    }),
  }));
  const actions={};
  for(const key of APP_ACTIONS)if(validId(raw.actions?.[key]))actions[key]=raw.actions[key];
  return {
    instruction:block(raw.instruction,1000),assistantName:line(raw.assistantName,80),sections,actions,
    ...files,
  };
}

function part(raw,seen){
  const kind=typeof raw?.kind==='string'?raw.kind:'';
  if(!PART_KINDS.includes(kind))return {kind:kind||'unknown'};
  if(!validId(raw.id)||seen.has(raw.id))return {kind:'unknown'};
  const out={kind,id:raw.id,title:line(raw.title,120)};
  seen.add(out.id);
  if(kind==='text'||kind==='list'){
    if(typeof raw.bind?.note!=='string'||typeof raw.bind?.section!=='string'||!line(raw.bind.section,120))return {kind:'unknown'};
    out.bind={note:raw.bind.note,section:line(raw.bind.section,120)};out.hint=line(raw.hint);out.label=line(raw.label,120)||out.title;out.guide=line(raw.guide,GUIDE_LIMIT);
    for(const key of ['brief','check']){
      if(raw[key]===undefined)continue;
      if(validId(raw[key]))out[key]=raw[key];
      else out.aiHookInvalid=true;
    }
  }
  if(kind==='steps')out.steps=list(raw.steps).slice(0,50).map(s=>({
    title:line(s?.title),state:['done','current','todo'].includes(s?.state)?s.state:'todo',
    ...(validId(s?.page)&&validId(s?.part)?{page:s.page,part:s.part}:{}),
    ...(validId(s?.action)?{action:s.action}:{}),
    ...(line(s?.sub,120)?{sub:line(s?.sub,120)}:{}),
  }));
  if(kind==='choice'){out.text=line(raw.text,1000);out.choices=list(raw.choices).slice(0,12).map(c=>({id:line(c?.id,80),title:line(c?.title,120)})).filter(c=>c.id);out.value=line(raw.value,80);out.action=idPattern.test(raw.action||'')?raw.action:'';}
  if(kind==='note')out.note=typeof raw.note==='string'?raw.note:'';
  if(kind==='people'){
    out.filter={property:line(raw.filter?.property,80),value:line(raw.filter?.value,200)};
    if(raw.people!==undefined){
      const ids=new Set();
      if(!Array.isArray(raw.people))throw Error(PAGES_FAILED);
      out.people=raw.people.map(row=>{
        if(!isPeopleRecordId(row?.id)||ids.has(row.id)||
           Object.keys(row).some(key=>!peopleRowKeys.has(key)))throw Error(PAGES_FAILED);
        ids.add(row.id);
        return {
          id:row.id,
          discussions:Object.hasOwn(row,'discussions')?readDiscussions(row.discussions):[],
          ...readPersonPresentation(row,line),
        };
      });
    }
  }
  if(kind==='action'){out.action=idPattern.test(raw.action||'')?raw.action:'';out.label=line(raw.label,80)||out.title;out.inputs=list(raw.inputs).slice(0,8).map(i=>({id:line(i?.id,80),label:line(i?.label,120)})).filter(i=>i.id);}
  if(kind==='action'&&out.action&&raw.jobBacked===true)out.jobBacked=true;
  if(out.action&&raw.continuable===true)out.continuable=true;
  if(kind==='files')Object.assign(out,filesPart(raw));
  if(kind==='app-board')Object.assign(out,appBoardPart(raw));
  return out;
}

/** @typedef {import('../shared/addon-people.mts').ProjectedPersonRow} ProjectedPersonRow */
/** @param {{filter:{property:string,value:string},people?:Omit<ProjectedPersonRow,'name'>[]}} part
 * @returns {ProjectedPersonRow[]}
 */
export function projectPeople(query,part){
  return query.withSnapshot(()=>{
    const {property,value}=part.filter;
    const declarations=new Map(part.people?.map(({id,...details})=>[id,details]));
    const visible=declarations.size?new Set(visibleRows(query,'contacts').map(person=>person.id)):new Set();
    return query.rows('contacts').filter(person=>!person.is_trashed&&!person.merged_into&&property&&value&&
      String(person.metadata?.[property]??person[property]??'')===value).map(({id,name})=>{
      const {discussions,...presentation}=declarations.get(id)??{};
      return projectPersonRow(id,name,presentation,discussions?.length&&visible.has(id)?discussions:undefined);
    });
  });
}

function validateDiscussionIdentities(parts){
  const definitions=new Map();
  for(const part of parts){
    if(part.kind!=='people')continue;
    for(const {id:person,discussions} of part.people??[]){
      for(const {id,title,prompt} of discussions){
        const key=JSON.stringify([person,id]),definition=JSON.stringify([title,prompt]);
        if(definitions.has(key)&&definitions.get(key)!==definition)throw Error(PAGES_FAILED);
        definitions.set(key,definition);
      }
    }
  }
}

export function validatePages(raw){
  if(raw?.format!==1||!Array.isArray(raw.pages))throw new Error(PAGES_FAILED);
  const ids=new Set(),pages=[];
  for(const p of raw.pages){
    if(!validId(p?.id)||ids.has(p.id))continue;
    ids.add(p.id);const seen=new Set();
    const parts=list(p.parts).slice(0,60).map(x=>part(x,seen));
    validateDiscussionIdentities(parts);
    const candidates=list(p.jobs).filter(entry=>{
      if(!validJobScope(entry)||!validJobId(entry.job))return false;
      const owner=parts.find(part=>part.id===entry.part);
      if(owner?.kind==='files'){
        return owner.files.find(file=>file.id===entry.file)?.actions.some(action=>action.id===entry.fileAction);
      }
      return !!owner?.action&&entry.file===undefined&&entry.fileAction===undefined;
    });
    const byScope=new Map();
    for(const entry of candidates){
      const scope=jobScope(entry),key=JSON.stringify(scope);
      byScope.set(key,byScope.has(key)?null:{...scope,job:entry.job});
    }
    const jobs=[...byScope.values()].filter(Boolean);
    const chatLabel=line(p.chat?.label,120),chatPrompt=line(p.chat?.prompt,500);
    pages.push({id:p.id,title:line(p.title,120)||p.id,intro:line(p.intro,1000),parts,
      ...(typeof p.walk==='boolean'?{walk:p.walk}:{}),
      ...(chatLabel?{chat:{label:chatLabel,...(chatPrompt?{prompt:chatPrompt}:{})}}:{}),
      ...(Array.isArray(p.jobs)||parts.some(item=>item.jobBacked)?{jobs}:{})});
  }
  if(!pages.length)throw new Error(PAGES_FAILED);
  return {menu:{title:line(raw.menu?.title,Infinity)||pages[0].title,icon:line(raw.menu?.icon,40)},pages};
}

export class AddonNotebook{
  constructor({addons,timeoutMs=20000}){Object.assign(this,{addons,timeoutMs});this.cache=new Map();this.listings=new Map();this.sequence=0;}
  // The installed, fetched add-on with this id and its catalog entry; null otherwise.
  installed(id){
    const {root}=this.addons,record=readAdded(root)[id],entry=this.addons.catalog.find(e=>e.id===id),dir=path.join(folderOf(root),String(id));
    return record&&entry&&fs.existsSync(dir)&&!movedOn(dir,record)?{entry,dir,record}:null;
  }
  run(found,args,{input,timeoutMs,signal}={}){
    signal?.throwIfAborted();
    const {root,env,run}=this.addons;
    return runStep(args,{dir:found.dir,root,env,run:(exe,a,o)=>run(exe,a,{...o,input,signal,timeoutMs:timeoutMs??o.timeoutMs})}).catch(error=>({code:null,stdout:'',stderr:'',error}));
  }
  async model(id,found,signal){
    if(!found?.entry.pages)return null;
    const sequence=++this.sequence;
    const revision=this.revision(found);
    try{
      const r=await this.run(found,found.entry.pages,{timeoutMs:this.timeoutMs,signal});
      signal?.throwIfAborted();
      if(r.code!==0)throw new Error(PAGES_FAILED);
      const model=validatePages(JSON.parse(r.stdout));
      const installed=this.installed(id);
      if(!installed||this.revision(installed)!==revision)return {error:PAGES_FAILED};
      const accepted=this.listings.get(id);
      // A slow command can answer with a snapshot taken before a newer command's answer.
      if(accepted?.revision===revision&&accepted.sequence>sequence)return accepted.model;
      this.listings.set(id,{sequence,revision,model});
      return model;
    }catch{signal?.throwIfAborted();return {error:PAGES_FAILED};}
  }
  revision({record}){return addonRevision(record);}
  latestPage(id,pageId){
    const found=this.installed(id),listing=this.listings.get(id);
    if(found&&listing?.revision===this.revision(found))return listing.model.pages.find(p=>p.id===pageId);
  }
  // Menu polls share a single command while it runs and for a minute after it answers.
  async summary(id){
    const found=this.installed(id);
    if(!found?.entry.pages){this.cache.delete(id);this.listings.delete(id);return {};}
    const revision=this.revision(found);
    let cached=this.cache.get(id);
    if(cached?.revision!==revision||cached.until<=Date.now()){
      cached={revision,until:Infinity};
      cached.result=this.model(id,found).then(model=>{
        cached.until=Date.now()+60000;
        return model;
      });
      this.cache.set(id,cached);
    }
    const m=await cached.result;
    if(!this.installed(id))return {};
    if(this.cache.get(id)!==cached)return this.summary(id);
    return !m.pages?.length?{pagesError:PAGES_FAILED}:{pages:{title:m.menu.title,icon:m.menu.icon,pages:m.pages.map(p=>({id:p.id,title:p.title}))},pagesRevision:revision};
  }
  // Every page of every installed add-on, for the notebook chat to find "lead me through <page>".
  async walkPages(signal){
    signal?.throwIfAborted();
    const out=[];
    for(const a of this.addons.list()){
      if(!a.installed)continue;
      const found=this.installed(a.id),m=found?await this.model(a.id,found,signal):null;
      for(const page of m?.pages??[])out.push({addon:a.id,page});
    }
    return out;
  }
  async page(id,pageId,{detail=false,strict=false,signal}={}){
    const found=this.installed(id);
    const model=await this.model(id,found,signal);
    const current=this.installed(id);
    if(!current)return null;
    if((strict||detail)&&(model?.error||addonRevision(found?.record)!==addonRevision(current.record))){
      throw Object.assign(new Error(PAGES_FAILED),{status:503});
    }
    if(!model?.pages)return null;
    const page=model.pages.find(p=>p.id===pageId);
    if(detail&&!page)return {pageRemoved:true};
    return page??null;
  }
  async changed(id,partId){
    const found=this.installed(id);
    if(!found?.entry.changed){this.cache.delete(id);return {changed:true};}
    const r=await this.run(found,[...found.entry.changed,'--field',partId],{timeoutMs:this.timeoutMs});
    this.cache.delete(id);
    return r.code===0?{changed:true}:{changed:false,message:'Saved. The add-on could not be told about it yet.'};
  }
  // `action <id>` with the person's inputs on stdin; the reply is {state,message,refresh}.
  async action(id,actionId,input,{managed=false,expectedJob,revision,signal}={}){
    const found=this.installed(id);
    if(!found?.entry.pages||!idPattern.test(actionId||'')||revision!==undefined&&this.revision(found)!==revision)return null;
    const r=await this.run(found,[found.entry.pages[0],'action',actionId],{input:JSON.stringify(input??{}),timeoutMs:120000,signal});
    signal?.throwIfAborted();
    this.cache.delete(id);
    return reply(r,{managed,start:true,expectedJob});
  }
  async job(id,jobId,{managed=false,stop=false,operation,expectedJob,revision}={}){
    const found=this.installed(id);
    if(!found?.entry.pages||!jobPattern.test(jobId||'')||revision!==undefined&&this.revision(found)!==revision)return null;
    const answer=reply(await this.run(found,[found.entry.pages[0],'job',jobId,...(stop?['--stop']:[])],{timeoutMs:20000,input:operation?JSON.stringify({operation}):undefined}),{managed,observation:managed,expectedJob});
    if(answer&&answer.state!=='working')this.cache.delete(id);
    return answer;
  }
}

const failed={state:'failed',message:'The add-on did not answer.',refresh:false};
function reply(r,{managed=false,observation=false,start=false,expectedJob}={}){
  const invalid=managed?null:failed;
  if(r.code!==0)return invalid;
  try{
    const v=JSON.parse(r.stdout);
    const job=(managed||start?validJobId(v?.job):jobPattern.test(v?.job||''))?v.job:undefined;
    const state=start&&v?.state===undefined&&job?'working':v?.state;
    if(!['done','failed','working','ask'].includes(state))return invalid;
    if(expectedJob){
      if((state==='working'||state==='ask')&&job!==expectedJob||v.job!==undefined&&job!==expectedJob)return invalid;
    }else if(managed&&(observation?state==='ask':state==='working'&&!job))return invalid;
    const answer=readActionReply({
      ...(v.choices===undefined?{}:{choices:v.choices}),
      state,message:(typeof v.message==='string'?v.message.trim():'')||(state==='failed'?failed.message:''),
      refresh:v.refresh===true,...(job?{job}:{}),...(typeof v.progress==='number'?{progress:v.progress}:{}),
    });
    return answer;
  }catch{return invalid;}
}
