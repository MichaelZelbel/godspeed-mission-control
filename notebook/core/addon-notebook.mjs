import fs from 'node:fs';
import path from 'node:path';
import {folderOf,readAdded,runStep} from './addons-install.mjs';

// AN ADD-ON'S PAGES IN THE NOTEBOOK (#1182). An installed add-on whose catalog entry has a `pages`
// command answers it with JSON: {format:1, menu:{title,icon}, pages:[{id,title,intro,parts:[...]}]}. This
// file checks that answer. Page loads read it fresh and menu requests share a short-lived answer. `action` and `job` run the same program as `pages`; `changed`
// runs after a bound field was written. Only plain data reaches the screen: the add-on never
// supplies HTML or script, and the notebook decides which note a field is written to.
export const PART_KINDS=['steps','text','list','choice','note','people','action'];
const idPattern=/^[a-z0-9-]{1,60}$/,jobPattern=/^[A-Za-z0-9._-]{1,80}$/;
const validId=value=>typeof value==='string'&&idPattern.test(value);
export const addonRevision=record=>record?JSON.stringify([record.commit,record.checked_at]):null;
export const PAGES_FAILED='This add-on did not say what its pages are, so it has none in the notebook.';
const line=(value,limit=300)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,limit):'';
const list=value=>Array.isArray(value)?value:[];

function part(raw,seen){
  const kind=typeof raw?.kind==='string'?raw.kind:'';
  if(!PART_KINDS.includes(kind))return {kind:kind||'unknown'};
  if(!validId(raw.id)||seen.has(raw.id))return {kind:'unknown'};
  const out={kind,id:raw.id,title:line(raw.title,120)};
  seen.add(out.id);
  if(kind==='text'||kind==='list'){
    if(typeof raw.bind?.note!=='string'||typeof raw.bind?.section!=='string'||!line(raw.bind.section,120))return {kind:'unknown'};
    out.bind={note:raw.bind.note,section:line(raw.bind.section,120)};out.hint=line(raw.hint);out.label=line(raw.label,120)||out.title;out.guide=line(raw.guide,1000);
    for(const key of ['brief','check']){
      if(raw[key]===undefined)continue;
      if(validId(raw[key]))out[key]=raw[key];
      else out.aiHookInvalid=true;
    }
  }
  if(kind==='steps')out.steps=list(raw.steps).slice(0,50).map(s=>({title:line(s?.title),state:['done','current','todo'].includes(s?.state)?s.state:'todo'}));
  if(kind==='choice'){out.text=line(raw.text,1000);out.choices=list(raw.choices).slice(0,12).map(c=>({id:line(c?.id,80),title:line(c?.title,120)})).filter(c=>c.id);out.value=line(raw.value,80);out.action=idPattern.test(raw.action||'')?raw.action:'';}
  if(kind==='note')out.note=typeof raw.note==='string'?raw.note:'';
  if(kind==='people')out.filter={property:line(raw.filter?.property,80),value:line(raw.filter?.value,200)};
  if(kind==='action'){out.action=idPattern.test(raw.action||'')?raw.action:'';out.label=line(raw.label,80)||out.title;out.inputs=list(raw.inputs).slice(0,8).map(i=>({id:line(i?.id,80),label:line(i?.label,120)})).filter(i=>i.id);}
  return out;
}

export function validatePages(raw){
  if(raw?.format!==1||!Array.isArray(raw.pages))throw new Error(PAGES_FAILED);
  const ids=new Set(),pages=[];
  for(const p of raw.pages){
    if(!validId(p?.id)||ids.has(p.id))continue;
    ids.add(p.id);const seen=new Set();
    pages.push({id:p.id,title:line(p.title,120)||p.id,intro:line(p.intro,1000),parts:list(p.parts).slice(0,60).map(x=>part(x,seen))});
  }
  if(!pages.length)throw new Error(PAGES_FAILED);
  return {menu:{title:line(raw.menu?.title,Infinity)||pages[0].title,icon:line(raw.menu?.icon,40)},pages};
}

export class AddonNotebook{
  constructor({addons,timeoutMs=20000}){Object.assign(this,{addons,timeoutMs});this.cache=new Map();}
  // The installed, fetched add-on with this id and its catalog entry; null otherwise.
  installed(id){
    const {root}=this.addons,record=readAdded(root)[id],entry=this.addons.catalog.find(e=>e.id===id),dir=path.join(folderOf(root),String(id));
    return record&&entry&&fs.existsSync(dir)?{entry,dir,record}:null;
  }
  run(found,args,{input,timeoutMs,signal}={}){
    signal?.throwIfAborted();
    const {root,env,run}=this.addons;
    return runStep(args,{dir:found.dir,root,env,run:(exe,a,o)=>run(exe,a,{...o,input,signal,timeoutMs:timeoutMs??o.timeoutMs})}).catch(error=>({code:null,stdout:'',stderr:'',error}));
  }
  async model(found,signal){
    if(!found?.entry.pages)return null;
    try{
      const r=await this.run(found,found.entry.pages,{timeoutMs:this.timeoutMs,signal});
      signal?.throwIfAborted();
      if(r.code!==0)throw new Error(PAGES_FAILED);
      return validatePages(JSON.parse(r.stdout));
    }catch{signal?.throwIfAborted();return {error:PAGES_FAILED};}
  }
  // Menu polls share a single command while it runs and for a minute after it answers.
  async summary(id){
    const found=this.installed(id);
    if(!found?.entry.pages){this.cache.delete(id);return {};}
    const revision=addonRevision(found.record);
    let cached=this.cache.get(id);
    if(cached?.revision!==revision||cached.until<=Date.now()){
      cached={revision,until:Infinity};
      cached.result=this.model(found).then(model=>{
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
      const found=this.installed(a.id),m=found?await this.model(found,signal):null;
      for(const page of m?.pages??[])out.push({addon:a.id,page});
    }
    return out;
  }
  async page(id,pageId,signal,{detail=false}={}){
    const found=this.installed(id);
    const model=await this.model(found,signal);
    const current=this.installed(id);
    if(!current)return null;
    if(detail&&(model?.error||addonRevision(found?.record)!==addonRevision(current.record))){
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
  async action(id,actionId,input,{signal}={}){
    const found=this.installed(id);
    if(!found?.entry.pages||!idPattern.test(actionId||''))return null;
    const r=await this.run(found,[found.entry.pages[0],'action',actionId],{input:JSON.stringify(input??{}),timeoutMs:120000,signal});
    signal?.throwIfAborted();
    this.cache.delete(id);
    return reply(r);
  }
  async job(id,jobId){
    const found=this.installed(id);
    if(!found?.entry.pages||!jobPattern.test(jobId||''))return null;
    const answer=reply(await this.run(found,[found.entry.pages[0],'job',jobId],{timeoutMs:20000}));
    if(answer.state!=='working')this.cache.delete(id);
    return answer;
  }
}

function reply(r){
  const failed={state:'failed',message:'The add-on did not answer.',refresh:false};
  if(r.code!==0)return failed;
  try{const v=JSON.parse(r.stdout);if(!['done','ask','failed','working'].includes(v?.state))return failed;return {state:v.state,message:(typeof v?.message==='string'?v.message.trim():'')||(v?.state==='failed'?failed.message:''),refresh:v?.refresh===true,...(jobPattern.test(v?.job||'')?{job:v.job}:{}),...(typeof v?.progress==='number'?{progress:v.progress}:{})};}
  catch{return failed;}
}
