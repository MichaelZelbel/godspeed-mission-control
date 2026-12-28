import { randomUUID } from 'node:crypto';
import {procedureKinds} from './kinds.mjs';
import {nextCalendarRun} from './calendar.mjs';
import {hash} from '../records/store.mjs';
import {QueryService} from '../query.mjs';
import {watchDue} from '../watch-commands.mjs';
import {beatWhile,HEARTBEAT_EVERY} from '../supervisor-health.mjs';
import {LEGACY_DEVICE} from '../device-id.mjs';
import {STARTING_ROUTINES} from '../starting-routines.mjs';
import {cronCalendar} from '../routine-times.mjs';
import {NO_AI_CONNECT} from '../no-ai.mjs';
import {queueNotice} from '../notices.mjs';
import {historyToClear} from '../history-retention.mjs';
// No goal-decision or goal-work (18 October 2026): a goal's loop is the original assistant's
// (mc-research, mc-decide, mc-work-run, run by Hermes' routines), the one every installation runs.
export const kinds = ['habit-check', 'coaching', 'deadline-reminder', 'profiling', 'review', 'morning-brief', 'audit', 'memory-review', 'watch',...procedureKinds];
const restartableReads=new Set(['disk-check','health-summary','watch','domain-watch','portfolio','connection-check','audit','selftest','job-check','spend-guard']);
// Checks that usually find nothing: a run of one that says nothing leaves no receipt (finish below).
const quietReads=new Set([...restartableReads,'coach-tick','journal-tick','coach-cycle','deadline-reminder']);
// The longest a job is taken to be working: a routine makes up to five AI calls of five minutes.
export const JOB_LIMIT=45*60000;
const KEEP_MS=14*86400000,KEEP_LAST=3,PRUNE_EVERY=6*3600000,PRUNE_BATCH=500;
// The routines a first setup makes, and what the setup says about each: the first run's own
// result, or that the routine is not due yet and when it first runs (a weekly review set up today
// first runs in a week). A routine that has run before (a repeated setup) says when it next runs:
// the time when that is today on the person's clock, else the day. Results for other routines are
// kept as they are.
// The Hermes starting routines the notebook runs itself when no assistant runs them.
const RECORD_STARTING_ROUTINES=['memory-daily'];
// The record scheduler's catalogue of starting jobs. A Hermes routine's name and time come from
// STARTING_ROUTINES, so both runtimes say the same thing. STARTING_ROUTINES is read only inside this
// function: starting-routines.mjs reaches this file through runtime.mjs, and a read while this
// module loads would fail when starting-routines.mjs is loaded first.
export function startingJobs(){
  return [{id:'deadline-reminder',kind:'deadline-reminder',interval_ms:3600000,first:'now'},{id:'coaching',kind:'coaching',interval_ms:604800000},{id:'profiling',kind:'profiling',interval_ms:86400000},{id:'review',kind:'review',interval_ms:604800000},
    ...STARTING_ROUTINES.filter(r=>RECORD_STARTING_ROUTINES.includes(r.key)).map(r=>({id:r.key,kind:r.key,routine:true,title:r.name,calendar:{time:cronCalendar(r.schedule).times[0]},interval_ms:86400000}))];
}
function startingJobRecord(entry,{owner,timezone,at}){
  const from=Date.parse(at);
  return {id:entry.id,kind:entry.kind,owner,paused:false,state:'pending',interval_ms:entry.interval_ms,
    next_run:entry.first==='now'?at:entry.calendar?nextCalendarRun({calendar:entry.calendar},timezone,from):new Date(from+entry.interval_ms).toISOString(),
    ...(entry.title?{title:entry.title}:{}),...(entry.calendar?{calendar:entry.calendar}:{})};
}
export function setupResults(store,results=[],now=Date.now()){
  const seen=new Set(results.map(r=>r.id)),out=[...results];
  // The day on the person's own clock: a routine due at 23:30 UTC first runs the next day in Berlin.
  let timeZone=store.get('settings','installation')?.timezone||'UTC';try{new Intl.DateTimeFormat('en',{timeZone});}catch{timeZone='UTC';}
  const day=at=>new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
  const time=at=>new Intl.DateTimeFormat('en-GB',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(at);
  const when=(job,at)=>!job.last_run?'it first runs on '+day(at):day(at)===day(now)?'it next runs at '+time(at):'it next runs on '+day(at);
  for(const {id} of startingJobs()){
    if(seen.has(id))continue;const job=store.get('jobs',id),at=Date.parse(job?.next_run);
    if(!job||!Number.isFinite(at))continue;
    out.push({id,state:'not due',next_run:job.next_run,reason:job.paused?'It is paused.':'Not due yet: '+when(job,at)+'.'});
  }
  return out;
}
export class Scheduler {
  // only: the kinds this scheduler runs (beside Hermes, the record routines
  // Hermes has no job for); delivery: where its results go, overriding settings.
  constructor(store, { device = store.device, executor = null, query = null, only = null, delivery = null, beatEvery = HEARTBEAT_EVERY, jobLimit = JOB_LIMIT } = {}) { this.store = store; this.device = device; this.executor = executor; this.query = query || new QueryService(store); this.only = only ? new Set(only) : null; this.delivery = delivery; this.beatEvery = beatEvery; this.jobLimit = jobLimit; this.running = false; this.unfinished = new Map(); }
  configure({ owner = this.device, timezone, goal, delivery = 'notebook', permissions = [] }) {
    const requestedTimezone=timezone;
    const existing = this.store.get('settings', 'installation');
    if (!goal?.trim()&&!existing) throw new Error('Name one goal to start');
    const firstGoal=existing&&!this.store.list('goals').length&&goal?.trim();
    if(existing){owner=existing.owner;timezone=firstGoal&&requestedTimezone?requestedTimezone:existing.timezone;delivery=existing.delivery;permissions=existing.permissions||[];}
    timezone||=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';new Intl.DateTimeFormat('en', { timeZone: timezone });
    const at = new Date().toISOString();
    return this.store.withLock(() => {
      const records = [(!existing||firstGoal&&requestedTimezone)&&this.store.prepare('settings', { id: 'installation', owner, timezone, delivery, permissions },existing),
        !this.store.get('profiles','owner')&&this.store.prepare('profiles', { id: 'owner', display_name: 'Owner', timezone }),
        goal?.trim()&&!this.store.list('goals').some(g=>g.title===goal.trim())&&this.store.prepare('goals', { title: goal.trim(), own_words:goal.trim(), status: 'adopted', areas: ['health','work-money','relationships'], progress: [] }),
        ...startingJobs().map(e=>this.store.prepare('jobs',startingJobRecord(e,{owner,timezone,at})))];
      const missing=records.filter(Boolean).filter(r=>!this.store.get(r.type,r.id)||r.type==='settings'&&firstGoal&&requestedTimezone);
      this.store.commit(missing); return { configured: true, preserved:!!existing, firstWorkPending: false };
    });
  }
  transfer(owner) {
    const setting = this.store.get('settings','installation'); if(!setting)throw new Error('Complete setup first');
    return this.store.withLock(()=>this.store.commit([this.store.prepare('settings',{owner},setting),...this.store.list('jobs').map(j=>this.store.prepare('jobs',{owner},j))]));
  }
  // A catalogue routine the notebook does not have yet (an older notebook, or one added to the
  // catalogue later) is created; one that exists is left as the person set it. The four first-setup
  // jobs are made only by setup.
  async addStartingJobs(settings,now,jobs=this.store.list('jobs')){
    const missing=()=>{const have=new Set(jobs.map(j=>j.id));return startingJobs().filter(e=>e.routine&&!have.has(e.id));};
    if(!missing().length)return;
    await this.store.withLockAsync(()=>{
      // A routine added later first runs at the next occurrence of its time after now (the coming 03:40, or tomorrow's
      // when today's has passed); the next occurrence is always after now, so adding it never starts a run inside a tick.
      const at=new Date(now).toISOString(),records=missing().map(e=>this.store.prepare('jobs',startingJobRecord(e,{owner:settings.owner,timezone:settings.timezone,at})));
      if(records.length)this.store.commit(records);
    });
  }
  // Looked for once when the server starts (an older notebook), not on every tick, so a tick reads the
  // folder no more often than before.
  async ensureStartingJobs(now=Date.now()){
    if(this.only)return;
    const settings=this.store.get('settings','installation');
    if(!settings||settings.owner!==this.device)return;
    await this.addStartingJobs(settings,now);
  }
  // Run now: the checks are answered at once and the run goes on in the background, since a routine
  // can take up to fifteen minutes (as NativeScheduler.startRun).
  startRun(id){
    this.requireRunnable(id);
    const run=this.runNow(id);this.started=run;run.catch(e=>{try{this.onFailure?.(e);}catch{}});
    return {started:true,id};
  }
  // Run now that waits for the run and answers what it did, for a routine that finishes quickly.
  async runAndWait(id){
    this.requireRunnable(id);
    const run=this.runNow(id);this.started=run;
    const result=await run;return result?[result]:[];
  }
  requireRunnable(id){
    const job=typeof id==='string'?this.store.get('jobs',id):null,settings=this.store.get('settings','installation');
    if(!job)throw new Error('Choose an existing routine');
    if(!settings||settings.owner!==this.device)throw new Error('Routines run on the machine named '+(settings?.owner||'in setup')+'. Run the routine there, or choose this machine to run the routines.');
    if(job.owner!==this.device||(this.only&&!this.only.has(job.kind)))throw new Error('This routine does not run here.');
    if(job.paused)throw new Error('This routine is paused. Resume it, then run it.');
    if(['awaiting_approval','needs_review'].includes(job.state))throw new Error('This routine needs its previous attempt reviewed before it can run.');
    if(this.running||this.unfinished.has(id))throw new Error('A routine is already running. Try again in a moment.');
  }
  async runNow(id,now=Date.now()){
    this.running=true;this.onProgress?.();
    try{
      await this.store.withLockAsync(()=>{const current=this.store.get('jobs',id);if(current&&Date.parse(current.next_run)>now)this.store.commit([this.store.prepare('jobs',{next_run:new Date(now).toISOString()},current)]);});
      return await this.run(id,this.store.get('settings','installation'),now);
    }finally{this.running=false;this.onProgress?.();}
  }
  // Which jobs this scheduler may start now. A job awaiting review is never
  // started: until 6 October 2026 one whose delivery was uncertain could be
  // unpaused by another route and its next run sent the message again.
  eligible(job,now){return (!this.only||this.only.has(job.kind))&&job.owner===this.device&&!job.paused&&!(Date.parse(job.next_run)>now)&&!['awaiting_approval','needs_review'].includes(job.state)&&!this.unfinished.has(job.id);}
  // The setup asks for its first run the way it asks the assistant's scheduler, with options
  // ({raise:true}); until 13 November 2026 those options were read as the time, so the first
  // setup ran every routine at once and each said "Invalid time value".
  // Routines that an older version stopped for good after three failed tries (no AI connected, a
  // busy night) start again at their next usual time. A routine whose delivery was uncertain, one
  // that sends outward, or one with an attempt still open is left for review: resumeChanges refuses those.
  async restartGivenUp(jobs,settings,now){
    const stopped=jobs.filter(j=>j.owner===this.device&&j.state==='needs_review'&&j.paused&&!j.outward&&(j.retry_count||0)>=(j.max_retries||3)&&(!this.only||this.only.has(j.kind)));
    if(!stopped.length)return;
    const {resumeChanges}=await import('./routine-control.mjs');
    for(const old of stopped)try{
      await this.store.withLockAsync(()=>{const current=this.store.get('jobs',old.id);if(!current||current.state!=='needs_review'||!current.paused)return;
        const changes=resumeChanges(this.store,settings,current,now);let next;try{next=nextCalendarRun(current,settings.timezone,now);}catch{next=changes.next_run;}
        this.store.commit([this.store.prepare('jobs',{...changes,paused:false,...(next?{next_run:next}:{})},current)]);});
    }catch{}
  }
  async tick(at = Date.now()) {
    const now=typeof at==='number'?at:at instanceof Date?at.getTime():Date.now();
    if (this.running) return [];
    this.running = true; this.onProgress?.();const results = [];
    try {
      let settings = this.store.get('settings','installation');
      // A notebook still owned by the old shared name (one that arrived by
      // sync or from a backup after this machine started) is taken over now.
      if(settings?.owner===LEGACY_DEVICE&&this.claimLegacy){try{await this.claimLegacy();}catch{}settings=this.store.get('settings','installation');}
      if (!settings || settings.owner !== this.device) return [];
      for(const finish of [...this.unfinished.values()])try{await finish();}catch{}
      const jobs=this.store.list('jobs');
      await this.restartGivenUp(jobs,settings,now);
      for (const snapshot of jobs) {
        // An inactive snapshot cannot authorize execution. A later activation
        // is picked up on the next tick; active work still rechecks current state.
        if(!this.eligible(snapshot,now))continue;
        settings=this.store.get('settings','installation');
        if(!settings||settings.owner!==this.device)break;
        // One job's trouble stays its own: until 6 October 2026 an invalid
        // schedule or a busy workspace while one job was being read ended the
        // tick for every job after it.
        try{const result=await this.run(snapshot.id,settings,now);if(result)results.push(result);}
        catch(error){results.push({id:snapshot.id,state:'not run',error:error.message});try{await this.remember(snapshot.id,error);}catch{}}
      }
      try{await this.prune(now);}catch{}
      return results;
    } finally { this.running=false;this.onProgress?.(); }
  }
  async run(id,settings,now){
    const job=this.store.get('jobs',id);if(!job||!this.eligible(job,now))return null;
    const receiptId = job.id + '-' + String(Date.parse(job.next_run));
    let previous = this.store.get('job_receipts', receiptId),recovery=null;
    if (previous) {
      // Never replay an uncertain side effect. An interrupted attempt stays visible.
      if(previous.state==='attempted'&&previous.pid&&Date.parse(previous.started_at)>Date.now()-600000){try{process.kill(previous.pid,0);return null;}catch{}}
      if(previous.state==='attempted'&&!job.outward&&restartableReads.has(job.kind)&&(previous.interruptions||[]).length<(job.max_retries||3))recovery=previous;
      else{await this.store.saveAsync('jobs',{id:job.id,state:previous.state==='verified'?'pending':'needs_review',paused:previous.state!=='verified',next_run:nextCalendarRun(job,settings.timezone,now)});return null;}
    }
    // A watch sweep with no topic due reads nothing and keeps no receipt; it
    // sleeps until the first topic is due (a day at most, so an edited topic
    // is found). Until 6 October 2026 one idle topic woke it every minute and
    // left some 4,400 files a day in the synced notebook.
    if(!recovery&&['watch','domain-watch'].includes(job.kind)&&!job.force_sources){
      const due=watchDue(this.query,job,now);
      if(due!==true){
        const at=new Date(Math.max(now+60000,Math.min(due??Infinity,now+86400000))).toISOString();
        await this.store.withLockAsync(()=>{const current=this.store.get('jobs',job.id);if(current?._hash===job._hash&&current.next_run!==at)this.store.commit([this.store.prepare('jobs',{next_run:at},current)]);});
        return null;
      }
    }
    const approval=job.approval_id?this.store.get('approvals',job.approval_id):null;
    if (job.outward && (!approval||approval.status!=='approved'||approval.payload_hash!==hash(job.payload)||approval.job_id!==job.id)) {
      await this.store.saveAsync('jobs',{id:job.id,state:'awaiting_approval'});return {id:job.id,state:'awaiting_approval'};
    }
    const receipt=await this.store.withLockAsync(()=>{
      const current=this.store.get('jobs',job.id),owner=this.store.get('settings','installation');
      const retained=this.store.get('job_receipts',receiptId);
      if(!current||owner?.owner!==this.device||current.owner!==this.device||current.paused||current.state==='needs_review'||current._hash!==job._hash||(recovery?retained?._hash!==recovery._hash:!!retained))return null;
      const permission=current.approval_id?this.store.get('approvals',current.approval_id):null;
      if(current.outward&&(!permission||permission.status!=='approved'||permission.payload_hash!==hash(current.payload)||permission.job_id!==current.id))return null;
      const r=this.store.prepare('job_receipts',{id:receiptId,job_id:job.id,kind:job.kind,state:'attempted',pid:process.pid,started_at:new Date(now).toISOString(),attempt_id:randomUUID(),...(recovery?{interruptions:[...(recovery.interruptions||[]),{attempt_id:recovery.attempt_id,started_at:recovery.started_at,recovered_at:new Date(now).toISOString(),reason:'Stopped read-only routine; no outward action is replayed'}]}:{})},recovery);
      const records=[r];if(recovery)records.push(this.store.prepare('work_items',{id:'routine-recovery-'+hash(receiptId),kind:'repair',job_id:job.id,failure_id:receiptId,state:'attempted',title:'Resume interrupted '+job.kind,allowed_action:'retry-read-only-routine',check:'The same scheduled read completes with a verified receipt'}));this.store.commit(records);return r;
    });
    if(!receipt)return null;this.onProgress?.();
    let result;
    let deliverySet=false;
    try {
      if (!this.executor) throw new Error('No assistant runtime configured');
      // The work beats the heartbeat while it is inside its time limit.
      result=await beatWhile(this.executor(job,{settings,store:this.store}),()=>this.onProgress?.(),{limitMs:this.jobLimit,every:this.beatEvery});
      await this.store.waitForWriter();
      if(!result?.verified)throw new Error('The executor returned no verified result');
      // A result of several saved messages (record_ids, a domain sweep's batches) is sent one
      // message at a time, and the list is kept on the run's receipt first, so a message this
      // run never tried is still known when a later batch's delivery is uncertain and the run
      // stops: the next run sends it (domain-watch.mjs, pendingDeliveries). An uncertain one
      // is never sent again (telegram.mjs).
      if((this.delivery||settings.delivery)==='telegram'&&!result.silent&&Array.isArray(result.record_ids)){
        if(!this.deliver)throw new Error('Connect Telegram before choosing to get results there');
        await this.store.saveAsync('job_receipts',{id:receipt.id,delivery_record_ids:result.record_ids});
        deliverySet=true;
        for(const recordId of result.record_ids)await this.deliver(receipt.id,{...result,record_id:recordId});
      }else
      if((this.delivery||settings.delivery)==='telegram'&&!result.silent){if(!this.deliver)throw new Error('Connect Telegram before choosing to get results there');await this.deliver(receipt.id,result);}
    } catch(e) {
      // A set of saved messages whose delivery became uncertain partway keeps its schedule: the
      // uncertain message is never sent again (Telegram's own receipt for it refuses), and the
      // next run at the usual time sends the messages this run never handed over
      // (domain-watch.mjs, pendingDeliveries); a slot moved later meanwhile is kept. Until 18 November 2026 the run paused the job for
      // a review nothing offered, so those messages were never sent.
      if(deliverySet&&e.code==='OUTWARD_UNCERTAIN')try{
        await this.store.waitForWriter();
        await this.store.saveAsync('job_receipts',{id:receipt.id,state:'failed',error:e.message,finished_at:new Date().toISOString()});
        await this.store.withLockAsync(()=>{const current=this.store.get('jobs',job.id);if(current){let next=null;if(!(Date.parse(current.next_run)>Date.parse(job.next_run)))try{next=nextCalendarRun(current,settings.timezone,now);}catch{}this.store.commit([this.store.prepare('jobs',{state:'failed',last_outcome:'One message may not have reached Telegram. It stays in your notebook and is not sent again; the messages after it are sent on the next run.',last_run:new Date(now).toISOString(),...(next?{next_run:next}:{})},current)]);}});
        return {id:job.id,state:'failed',error:e.message};
      }catch{}
      // No AI connected yet is not a failure of the routine: nothing ran, so no try is used up and
      // no failed receipt is kept. The routine waits for its next usual time. Until 28 December
      // 2026 three such nights stopped it for good, and a person who connected an AI later found
      // the routine paused.
      if(e?.message===NO_AI_CONNECT)try{
        await this.store.waitForWriter();
        await this.store.withLockAsync(()=>{const current=this.store.get('jobs',job.id);if(!current)return;let next=null;try{next=nextCalendarRun(current,settings.timezone,now);}catch{}
          this.store.commit([this.store.prepare('jobs',{state:'pending',last_outcome:e.message,last_run:new Date(now).toISOString(),...(current._hash===job._hash?{next_run:next||new Date(now+3600000).toISOString()}:{})},current)],{removeKeys:['job_receipts/'+receipt.id]});});
        return {id:job.id,state:'waiting',error:e.message};
      }catch{}
      const retry=(job.retry_count||0)+1,exhausted=retry>=(job.max_retries||3),needsReview=e.code==='OUTWARD_UNCERTAIN';
      try{
        await this.store.waitForWriter();
        await this.store.saveAsync('job_receipts',{id:receipt.id,state:'failed',error:e.message,finished_at:new Date().toISOString()});
        if(recovery)await this.store.saveAsync('work_items',{id:'routine-recovery-'+hash(receiptId),state:'needs_review',error:e.message});
        await this.store.withLockAsync(()=>{const current=this.store.get('jobs',job.id);if(current)this.store.commit([this.store.prepare('jobs',{state:needsReview?'needs_review':'failed',paused:needsReview||current.paused,retry_count:exhausted&&!needsReview?0:retry,last_outcome:e.message,last_run:new Date(now).toISOString(),...(current._hash===job._hash?{next_run:exhausted&&!needsReview?(()=>{try{return nextCalendarRun(current,settings.timezone,now);}catch{return new Date(now+86400000).toISOString();}})():new Date(now+Math.min(60000*2**retry,3600000)).toISOString()}:{})},current)]);});
        if(exhausted&&!needsReview)try{queueNotice(this.store,{id:'routine-gave-up-'+receipt.id,text:'The routine "'+(job.title||job.kind)+'" failed '+retry+' times in a row. It tries again at its next usual time. The last problem was: '+String(e.message).slice(0,200),about:job.title||job.kind});}catch{}
      }catch{}
      return {id:job.id,state:'failed',error:e.message};
    }
    // The work and its delivery succeeded; what follows is bookkeeping, kept
    // apart. Until 6 October 2026 it shared the work's try: a busy workspace
    // while writing the receipt turned a delivered run into "failed", and the
    // retry ran the routine and sent its message again. Bookkeeping that cannot
    // be written now is tried again on the next tick, and the job is not
    // started again meanwhile.
    const finish=()=>this.finish(job,receipt,receiptId,recovery,result,settings,now);
    try{await finish();}catch(error){this.unfinished.set(job.id,finish);return {id:job.id,state:'verified',finished:false,error:error.message};}
    return {id:job.id,state:'verified'};
  }
  async finish(job,receipt,receiptId,recovery,result,settings,now){
    // A read that found nothing to say leaves no receipt: the job's next run
    // records that it ran. After a failure the next success keeps its receipt,
    // the evidence a repair waits for.
    // A run that worked around a problem (a domain sweep where no registry answered for a
    // domain, domain-watch.mjs) keeps its receipt, the run's outcome that names the problem,
    // even when it had nothing to send.
    if(Array.isArray(result?.lookup_failures)&&result.lookup_failures.length)result={...result,silent:false};
    const quiet=quietReads.has(job.kind)&&!job.outward&&!recovery&&result.silent&&!result.record_id&&!(job.retry_count>0)&&(job.last_outcome===undefined||job.last_outcome==='verified');
    let next,invalid=null;
    await this.store.withLockAsync(()=>{
      const current=this.store.get('jobs',job.id),records=[],removeKeys=[];
      if(current&&current._hash===job._hash){try{next=nextCalendarRun(current,settings.timezone,now);}catch(error){invalid=error;}}
      if(quiet)removeKeys.push('job_receipts/'+receipt.id);
      else records.push(this.store.prepare('job_receipts',{state:'verified',result,finished_at:new Date().toISOString()},this.store.get('job_receipts',receipt.id)));
      if(recovery)records.push(this.store.prepare('work_items',{id:'routine-recovery-'+hash(receiptId),state:'verified',evidence:receipt.id},this.store.get('work_items','routine-recovery-'+hash(receiptId))));
      // A schedule that cannot name its next run is held for review rather
      // than run again from the same slot.
      if(current)records.push(this.store.prepare('jobs',{state:invalid?'needs_review':'pending',...(invalid?{paused:true}:{}),last_outcome:invalid?'Ran, but its schedule has no next run: '+invalid.message:'verified',last_run:new Date(now).toISOString(),retry_count:0,...(next?{next_run:next}:{})},current));
      this.store.commit(records,{removeKeys});
    });
    this.unfinished.delete(job.id);
  }
  // Why a job could not be started, on the job, once.
  async remember(id,error){
    const outcome='Not run: '+String(error.message).slice(0,300);
    await this.store.withLockAsync(()=>{const current=this.store.get('jobs',id);if(current&&current.last_outcome!==outcome)this.store.commit([this.store.prepare('jobs',{last_outcome:outcome},current)]);});
  }
  // Run receipts and the earlier versions of jobs and receipts are system
  // bookkeeping. Until 6 October 2026 nothing removed them, and every one was
  // synced through Git and held in memory. Kept: the receipts of the last two
  // weeks, the last three verified runs of each job and every failed or
  // interrupted one. The earlier versions of records follow history-retention.mjs (the short rule
  // for bookkeeping nothing reads, the careful rule for everything else).
  async prune(now){
    if(!this.pruneAgain&&now-(this.prunedAt||0)<PRUNE_EVERY)return 0;
    this.prunedAt=now;
    const cutoff=now-KEEP_MS,keys=[],seen=new Map(),of=type=>typeof this.store.ofType==='function'?this.store.ofType(type):this.store.list(type);
    const runs=of('job_receipts').filter(r=>r.state==='verified'&&r.job_id&&r.id.startsWith(r.job_id+'-')&&/^\d+$/.test(r.id.slice(r.job_id.length+1))).sort((a,b)=>String(b.finished_at||b.updated_at).localeCompare(String(a.finished_at||a.updated_at)));
    for(const r of runs){const n=seen.get(r.job_id)||0;seen.set(r.job_id,n+1);if(n>=KEEP_LAST&&Date.parse(r.finished_at||r.updated_at)<cutoff)keys.push('job_receipts/'+r.id);}
    // The versions to clear are worked out once a round and then taken in batches: a round that still has
    // 20,000 to go does not group the whole history again on every tick (the rest waits in this.waiting).
    const history=this.pruneAgain&&this.waiting?this.waiting.filter(k=>!this.store.records||this.store.records.has(k)):historyToClear(this.store,now);
    // The old whole-conversation copies (conversation_messages with state_snapshot and no role) are
    // NOT removed yet. Machines still on the release before this one would count each removal as a
    // record deleted without a tombstone and stop syncing. The sync rule (file-policy.mjs, isSnapshotCopy)
    // ships now; the removal is switched on one release later, when every machine accepts it.
    const all=[...keys,...history],batch=all.slice(0,PRUNE_BATCH);this.pruneAgain=all.length>batch.length;this.waiting=history.slice(Math.max(0,batch.length-keys.length));
    if(batch.length)await this.store.withLockAsync(()=>this.store.commit([],{removeKeys:batch}));
    return batch.length;
  }
}
