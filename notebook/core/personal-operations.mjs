import fs from 'node:fs';import path from 'node:path';
import {hash,atomic,encode} from './records/store.mjs';
import {Scheduler} from './jobs/scheduler.mjs';
import {nativeOperation,addonCommand,ensureNativeSchedules} from './native-personal.mjs';
import {cardCommand,importCardFiles} from './card-commands.mjs';
import {dueCommand,dueRows,addDueObligation,localDay} from './native-due.mjs';
import {subscriptionCommand} from './subscriptions.mjs';
import {watchCommand,addWatchTopic} from './watch-commands.mjs';
import {leadCommand} from './lead-commands.mjs';
import {radarCommand,RADAR_READS} from './radar-lifecycle.mjs';
import {localParts,addDays,zonedToUtc,now as clockNow} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';
import {trackerOperation,TRACKER_OPERATIONS} from './tracker-operations.mjs';
import {proposalState,card,findTracker} from './trackers.mjs';
import {isHabitRef,assertHabitProgressRequest} from './habit-trackers.mjs';
import {headacheOperation,headacheArgs} from './headache-operation.mjs';
import {charmOperation,charmArgs,charmConversation,charmNow} from './charm-operation.mjs';
import {isYes,isNo,isExplicitReset} from '../../third-party/addons/godspeed-charm/lib/words.mjs';
import {cycleOperation,cycleTracker,DELETE_MS} from './cycle-operations.mjs';
import {foodOperation,foodTracker} from './food-operations.mjs';
import {mealOf} from './food.mjs';
import {CYCLE_WORDS,PERIOD_WORDS,OVER_WORDS,FLOW_WORDS,WHERE_WORDS,SYMPTOMS} from './cycle.mjs';
import {nextCalendarRun} from './jobs/calendar.mjs';
import {expectedHash} from './expected-hash.mjs';
import {healthFeedId} from './health-feed-id.mjs';
import {readNumber,readNumberOrNull} from './numbers.mjs';
import {resumeChanges} from './jobs/routine-control.mjs';
import {readTable} from '../../third-party/addons/godspeed-coach/lib/auto.mjs';
import {visibleRows} from './visibility.mjs';
import {MANUAL_VIA} from './health-inputs.mjs';
import {screenSuggestions,knownRecords} from './suggestion-filter.mjs';
import {fieldList} from './fields.mjs';
import {checkOutboundURL} from './outbound-fetch.mjs';
import {addDomainWatch,listDomainWatches,removeDomainWatch} from './domain-watch.mjs';
export const operationContract=`Return JSON {reply,language,notes_created?:[{title,content}],operations?:[{type,source_quote,...fields}]}. language is the two-letter code of the language the user's current message is written in (en, de, ...); write reply in that language. Use an operation only when the user's current message explicitly requests that change. source_quote must be exact user words requesting it, never a note quote. Supported operations:
goal-add {title,measure,status?:adopted|provisional}; goal-change {id,title?,measure?,lead?:"<what is counted> | total or per week | <where it is read>",status?:adopted|provisional|paused|achieved|retired,reason}; goal-outcome {id,evidence,value?,outcome};
goal-reading {id,value,where?,on?:YYYY-MM-DD}: the user gives a number for a supplied goal's weekly number (its lead), as a number they said ("I wrote 1,400 words this week", "14 subscribers now"). where is where they read it, in their words when they said; on only when they named another day. A number for a goal without a weekly number is not a reading: say so and ask what is counted.
obligation-add {title,done_when,due_at?,cost?,target_at?,recurrence?:{days}}: done_when is what is true when it is finished and cost what passing due_at costs them (needed with due_at), both in the user's words; ask for either one they did not say, never invent it; obligation-complete {id,evidence}; obligation-snooze {id,until};
coach-open {area:health|work-money|relationships,question}; coach-reply {id,content}; coach-close {id}; habit-agree {talk_id,title,agreement,check_at}; habit-observe {id,observation,answer:done|no|skip};
journal-add {content}; journal-switch {enabled}; health-add {metric,value,unit,observed_at};
domain-watch-add {domain}: add the domain the user explicitly asks to watch ("watch the domain example.com"); domain-watch-list {}: list watched domains when explicitly asked; domain-watch-remove {domain}: stop watching the named domain.
memory-confirm {label,value,evidence_quote,subject_type:self|contact|entity,subject_id?:actual supplied ID,replaces_claim_id?:actual supplied current claim ID}; memory-propose {label,value,evidence_quote,subject_type:self|contact|entity,subject_id?:actual supplied ID};
Memory must identify whose fact it is. Use self only for the user's own fact, contact for a supplied person, and entity for a supplied thing. Never save another person's fact as self. Ask when the person or thing is ambiguous or missing; never invent an ID.
When correcting an existing remembered fact, memory-confirm MUST include replaces_claim_id from the supplied current claims. Preserve its actual attribute even if the user calls it something different. A new label does not correct an existing fact. Ask which fact when it is ambiguous; do not claim a correction without identifying the old claim.
routine-change {id,paused?,calendar?:{time:HH:MM,weekdays?:[0..6]}}; forecast-settle {id,observed,evidence}.
tracker-hold {name,unit?,cadence?:daily|any,fields?:[{label,type:number|text|boolean,unit?,min?,max?}],talk?:<coaching area that reads it, such as health>,value?,data?,note?,on?:YYYY-MM-DD or his own day words ("Friday", "yesterday"),at?:HH:MM}: the user says "track <something>" and no supplied tracker has that name or clearly means it, or asks to set up a tracker ("I want to track my sleep: hours, and quality from 1 to 5": one tracker with every column he named in fields, a range as min and max). It asks once; it creates nothing. Something that happened, with no number ("track sauna"), is only {name}: it counts each time.
tracker-create {proposal_id?,name?,unit?,cadence?,fields?,talk?}: the user says yes to a supplied pending tracker question (pass its proposal_id; carry any change he asked for, such as another name or unit), or explicitly asks to set up a tracker with its columns.
track {tracker,value?,data?,note?,on?,at?,new_name?}: the user tracks something a supplied tracker records. tracker is its id; a tracker with several columns takes data by their keys. When he used a new word for an existing tracker, pass it as new_name. Another day: on is his own day words ("Friday", "yesterday") or YYYY-MM-DD; a weekday is the most recent one, worked out by the operation.
tracker-correct {tracker,entry_id?,value?,data?,remove?:boolean}: the user corrects or removes an entry ("that was 91, not 92", "delete the last belly"). Without entry_id it is his most recent entry in that tracker.
tracker-talk {tracker,talk,remove?:boolean,instead?:boolean}: the user says a coaching talk may look at a supplied tracker ("The health talk may also look at my sleep tracker"), or no longer needs it (remove:true, "The health talk no longer needs my sleep tracker"). talk is the coaching area, such as health. Any number of talks may look at a tracker: adding one never asks and the others keep looking at it; instead:true only when his own words say this talk should look at it instead of the others. A supplied habit tracker (specialist habit) the same way ("The work talk may also look at my stretching habit"): its own area's talk always looks at it and is never removed.
habit-progress {tracker,action:display|pause|resume|exempt|schedule,display?:standard|calm,on?:YYYY-MM-DD,from?:YYYY-MM-DD,to?:YYYY-MM-DD,days?:daily or mon,wed,fri,words?}: only for supplied habit trackers. Calm hides streak pressure. Pause/resume records dated status. Exempt excuses an inclusive date range for holiday, illness or outages without spending protection. Schedule records the effective date. Never infer that an unanswered day means not done.
Never invent a tracker; never create one without his yes. Relay the operation's reply as the answer.
A message that starts with "track journal" or "track Tagebuch" names the journal: it is journal-add {content:<the words after it>}, never a tracker. Any other message that starts with "track" goes, in this order: the name of a supplied habit tracker (specialist habit) is track {tracker:<its id>,answer?:done|no|skip}; a headache, a pill or a pain level is headache; the period, the cycle or a cycle symptom ("track period", "track Periode", "track cramps") is cycle; food, a meal or something she ate or drank ("track food, ...", "track lunch, ...", "track usual breakfast") is food; the Charm Challenge ("track charm challenge", "track charm slip") is charm, never a tracker; a supplied tracker's name or other name is track; only a name nothing supplied has is tracker-hold.
cycle {action:track|over|forecast|leave-out|count|heads-up|talk|decline|delete,flow?:spotting|light|medium|heavy|unspecified,pain?:0-3,pain_where?:[belly|back|head],symptoms?:[cramps|headache|bloating|breast tenderness|acne|low mood|irritable|low energy|poor sleep|cravings|digestion|discharge],note?,on?:YYYY-MM-DD,start?:YYYY-MM-DD,why?:outlier|pregnancy|breastfeeding|contraception,enabled?:boolean,talk?,confirm?,language}: her period and cycle; personal.cycle is her cycle tracker (null: none yet). track is a day ("track period, heavy, cramps 2"; a headache named as one of the day's symptoms is a symptom here): flow is the amount she said, unspecified when she says she has her period without an amount, left out for a day of symptoms only; with no cycle tracker it asks its setup question, and her yes is tracker-create with that question's id. "period over" is over. "when is my next period?" is forecast. Her answer to "Leave this one out of the forecast?": yes is leave-out, no is count. A cycle affected by pregnancy, breastfeeding or starting or stopping hormonal contraception is leave-out with why and start (the day it began; without start, the cycle she is in now). "tell me two days before my period" is heads-up {enabled:true}, stopping it {enabled:false}. "my health talk may read my cycle" is talk {talk:"health"}. "delete my cycle tracker" is delete; her yes to that question is delete {confirm:<personal.cycle.deletion.request_id>}. A question about a fertile window, ovulation, safe days, conceiving or avoiding pregnancy, contraception or a diagnosis is decline: never answer it yourself. Pass language. Relay the operation's reply as the answer.
food {action:track|answer|remember|correct|today|target|settings|talk|search|status,items?:[{food,item,grams?,count?,unit?,assumed?}],meal?:breakfast|lunch|dinner|snack|none,preset?,question?,grams?,name?,entry_id?,remove?,totals?,sex?:female|male,age?,height_cm?,weight_kg?,activity?:sedentary|light|moderate|very|extra,goal?:lose|keep|gain,numbers?,eating_disorder?,pregnant?,breastfeeding?,talk?,on?:YYYY-MM-DD,at?:HH:MM,language}: what she eats; personal.food is her food tracker (null: none yet) with its open questions, and personal.food.candidates the food table's matches for her words, each with its id. track is a meal: one item per food, food is a candidate's id (choose the plain food she means; when none fits, ask her and write nothing), item her word for it, grams only when she said a weight, count and unit when she said pieces or a container ("half a pack": count 0.5, unit "pack"), and for a piece of a standard size or a food with no amount you may add your typical weight as grams with assumed:true; never assume the size of a pack, bowl, plate, glass or can: leave grams out and code asks her once. With no food tracker it asks its setup question; her yes is tracker-create with that question's id, with answers:[{grams}] when she gave the asked amounts in the same message, and eating_disorder:true when she says she has or had one. Her answer to an amount question is answer {grams} (the size of the whole pack, bowl or glass, or the grams of the item). "remember this as my usual lunch" is remember {name:"lunch"}; "track usual lunch" is track {preset:"lunch"}. "the eggs were three" is correct {item:"eggs",count:3}; "delete the eggs" is correct {item:"eggs",remove:true}. "what did I eat today?" is today, with totals:true when she asks for calories or totals. "set my food target" is target with what she said about herself (never guess her age, height, weight, activity or goal). "stop showing calories" is settings {numbers:false}; "show calories again" {numbers:true}; pregnancy, breastfeeding or an eating disorder she mentions go in settings or target as true. Pass language. Every number in the answer is the operation's: relay its reply as the answer, word for word.
headache {action:start|log|set|med|end|cancel,at?,from?,to?,pain?,side?,quality?,symptoms?:[word],triggers?:[word],meds?:[{med,dose?}],taken?,episode?}: a headache or migraine, with or without "track". start: one going on now (at: when it began, as he said it: HH:MM, "yesterday HH:MM" or -30m); log: one already over (from and to); set: more about one (pain, side, what it feels like, a symptom, a trigger he named, a corrected time); med: a pill or other medicine; end: it is over (at, if he said when); cancel: it was a mistake. The open headaches are in personal.headache with their ids; without episode it is the open one. Pain is only a number he gave; never guess a trigger; never do clock sums.
charm {action:start|status|asked|answer|slip|stop,answer?:yes|no,words}: the Charm Challenge, 21 days of charming the AI into the result instead of arguing with it. personal.charm is its [godspeed-charm] block for this chat (null: none runs), and the notebook names this chat itself. words is their message as they wrote it. start, status and stop only when they ask for that ("start the Charm Challenge", "how is my Charm Challenge?", "stop the Charm Challenge"). asked when the block's rule says this message was or might be a slip: first do everything it asked; the notebook ends your reply with the one question, so never write it yourself. answer only when the block shows an open question for this chat and the message is a plain yes or no. slip only for a plain "charm slip" or "reset my Charm Challenge". Never a reset without a yes. Every other charm reply is the operation's own line.
Every operation MUST contain source_quote. Copy the entire current user message exactly into that field, including the request verb. Without it, no operation can run. Use supplied IDs; ask to resolve ambiguity. ISO dates must include timezone. No outward actions or credentials. Never claim a change persisted until the operation succeeds.`;
const required=(value,label)=>{if(typeof value!=='string'||!value.trim())throw Error(label+' is required');return value.trim();};
const date=(value,label)=>{required(value,label);if(!Number.isFinite(Date.parse(value))||!/(Z|[+-]\d\d:\d\d)$/.test(value))throw Error(label+' needs an ISO date with timezone');return new Date(value).toISOString();};
function memorySubject(domains,input){
 const type=input.subject_type||(input.contact_id?'contact':input.entity_id?'entity':'self');
 if(!['self','contact','entity'].includes(type))throw Error('Choose whose fact this is: yourself, a person or a thing');
 const ids=[input.subject_id,input.contact_id,input.entity_id].filter(Boolean);
 if(new Set(ids).size>1||input.contact_id&&type!=='contact'||input.entity_id&&type!=='entity'||type==='self'&&ids.length)throw Error('The memory subject is inconsistent');
 if(type==='self')return {subject_type:'self',subject_id:null};
 const id=required(ids[0],'Memory subject ID'),row=visibleRows(domains.query,type==='contact'?'contacts':'entities').find(r=>r.id===id&&!r.removed_at&&!r.is_trashed&&!r.merged_into);
 if(!row)throw Error('Choose an existing visible person or thing before saving their fact');
 return {subject_type:type,subject_id:id,...(type==='contact'?{contact_id:id}:{entity_id:id})};
}
function memoryCorrection(domains,input,subject){
 if(!input.replaces_claim_id)return {};
 const fact=visibleRows(domains.query,'profile_facts').find(r=>r.claim_id===input.replaces_claim_id&&r.is_current&&r.show_to_agent);
 if(!fact||fact.subject_type!==subject.subject_type||(fact.subject_id||null)!==(subject.subject_id||null))throw Error('Choose an existing visible current claim belonging to this same memory subject');
 const claim=domains.store.get('claims',fact.claim_id);
 return {attribute:fact.attribute,label:fact.label||input.label,replaces_claim_id:claim.id,replaces_claim_hash:claim._hash};
}
// The coaching, habit and journal operations write the add-ons' own files,
// outside the record store, so no record transaction can take them back.
const NATIVE=['coach-open','coach-reply','coach-close','habit-agree','habit-observe','journal-add','journal-switch'];
function nativeArguments(input){
 const type=input.type;
 if(type==='coach-open'){if(!['health','work-money','relationships'].includes(input.area))throw Error('Choose a supported coaching area');required(input.question,'Coaching question');}
 if(type==='coach-reply')required(input.content,'Reply');
 if(type==='habit-agree'){required(input.title,'Habit');required(input.agreement,'Explicit agreement');date(input.check_at,'Next check-in');}
 if(type==='habit-observe'){required(input.observation,'Observation');if(!['done','no','skip'].includes(input.answer))throw Error('Habit observation needs an explicit done, no or skip answer');}
 if(type==='journal-add')required(input.content,'Journal entry');
 if(type==='journal-switch'&&typeof input.enabled!=='boolean')throw Error('Choose enabled or disabled');
 // The reminders mc-due keeps (native-due.mjs), checked here before any change is made.
 if(type==='obligation-complete')required(input.evidence,'Completion evidence');
 if(type==='obligation-add'){required(input.title,'Obligation');required(input.done_when,'What is true when it is done');if(!input.due_at&&!input.target_at)throw Error('An obligation needs a target or a deadline');if(input.due_at){date(input.due_at,'Deadline');required(input.cost,'What passing the deadline costs');}if(input.target_at)date(input.target_at,'Target');}
 if(type==='obligation-snooze')date(input.until,'Pause until');
}
// With the original assistant every obligation is one of mc-due's reminders, which is what the
// deadline reminders and the morning brief read (native-due.mjs, addDueObligation). Since
// 30 October 2026 such a reminder is a page under Deadlines/ in the notebook's own records (#90);
// which runtime this is has not changed.
const remindersHere=domains=>process.env.GODSPEED_ORIGINAL_RUNTIME==='on'||!!domains.nativeScheduler;
// A habit's day is written to the coach's own file, as habit-observe writes it (habit-trackers.mjs).
const habitTrack=(domains,op)=>['track','tracker-correct','habit-progress'].includes(op.type)&&isHabitRef(domains.store,op.tracker);
// A goal's weekly number (its LEAD: "<what is counted> | total or per week | <where it is read>").
export const leadOf=goal=>{const p=String(goal?.lead||'').split('|').map(s=>s.trim());return p.length===3&&p[0]&&['total','per week'].includes(p[1])&&p[2]?{what:p[0],kind:p[1],where:p[2]}:null;};
const measured=op=>op.value!==undefined&&op.value!==null&&op.value!=='';
// A reading is written by mc-goals into the goal's own card (tools/goals.js read), the same line
// the morning decision writes and settle judges by, so it is a card command in either runtime.
const readsLead=(domains,op)=>op.type==='goal-reading'||op.type==='goal-outcome'&&measured(op)&&!!leadOf(domains.query.rows('goals').find(g=>g.id===op.id));
// A headache is written by the headache add-on into its tracker's files (headache-operation.mjs),
// and the Charm Challenge by the charm add-on into its own (charm-operation.mjs).
const outsideRecords=(domains,op)=>NATIVE.includes(op.type)||op.type==='headache'||op.type==='charm'||habitTrack(domains,op)||readsLead(domains,op)||op.type==='routine-change'&&!!domains.nativeScheduler||process.env.GODSPEED_ORIGINAL_RUNTIME==='on'&&['goal-add','goal-change','goal-outcome','forecast-settle'].includes(op.type)||['obligation-complete','obligation-snooze'].includes(op.type)&&dueRows(domains.store).some(d=>d.id===op.id)||op.type==='obligation-add'&&remindersHere(domains);
// The same domains, reading and writing a staged view of the store.
const staged=(domains,store)=>{const query=new domains.query.constructor(store);query.nativeHermesHome=domains.query.nativeHermesHome;return Object.assign(Object.create(Object.getPrototypeOf(domains)),domains,{store,query});};
// A copy of the records to try a change on, without the workspace lock and
// never written: what Store.transaction stages, kept here.
function rehearsal(store){
 const records=new Map(store.scan()),view=Object.create(store);
 return Object.assign(view,{records,scan:()=>records,withLock:fn=>fn(),snapshot:fn=>fn(),
  get:(type,id)=>records.get(type+'/'+id)||[...records.values()].find(r=>r.type===type&&((r.former_ids||[]).includes(id)||(r.aliases||[]).includes(id)))||null,
  list:(type,{removed=false}={})=>[...records.values()].filter(r=>r.type===type&&(removed||!r.removed_at)),
  commit:rows=>{for(const raw of rows){const record={...raw};delete record._hash;records.set(record.type+'/'+record.id,{...record,_hash:hash(encode(record))});}}});
}
// THIS WEEK'S NUMBER, AS THE NOTEBOOK HEARD IT (18 October 2026). A goal's moves are judged seven days
// after they went live by its weekly number (mc-goals settle), and only a READ line on the card is
// a reading. Until this change "Record the outcome" in the notebook kept the number the person typed
// in a PROGRESS line, where settle never looks, so a goal whose number only the person can tell
// could never get a verdict. A reading goes in with `mc-goals read`, dated the person's own day.
function readingDay(store,on){
 const timezone=store.get('settings','installation')?.timezone||'UTC',today=localParts(new Date(),timezone).date;
 if(on===undefined||on===null||on==='')return today;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(on))||Number.isNaN(Date.parse(on+'T00:00:00Z')))throw Error('Say the day of the reading as YYYY-MM-DD');
 if(on>today)throw Error('A reading cannot be dated after today');
 return on;
}
function goalReading(domains,input){
 const {store,query}=domains,id=required(input.id,'Goal');
 const goal=query.rows('goals').find(g=>g.id===id&&!g.removed_at);if(!goal)throw Error('Choose an existing goal');
 if(!leadOf(goal))throw Error('This goal has no weekly number yet, so there is nothing to read. Name what is counted first.');
 const value=typeof input.value==='string'?(()=>{try{return readNumber(input.value,{language:store.get('settings','installation')?.language});}catch(e){if(e.code==='NUMBER_UNCLEAR')throw e;return NaN;}})():input.value;
 if(typeof value!=='number'||!Number.isFinite(value)||!/^-?\d+(?:\.\d+)?$/.test(String(value)))throw Error('A reading is a plain number, as you read it');
 const quote=typeof input.source_quote==='string'?input.source_quote.replace(/\s+/g,' ').trim().slice(0,200):'';
 const where=(typeof input.where==='string'&&input.where.replace(/\s+/g,' ').trim().slice(0,300))||(quote?'you said: "'+quote.replace(/"/g,"'")+'"':'you entered it in the notebook');
 const day=readingDay(store,input.on);
 cardCommand(store,{card:'goals',args:['read',goal.id,String(value),'--where',where,'--date',day]},{delegated:domains.delegated===true});
 return {...(query.rows('goals').find(g=>g.id===goal.id)||goal),reading:{date:day,value,where}};
}
export function personalOperation(domains,input){
 const {store,query}=domains,type=input.type;
 if(type==='goal-reading')return goalReading(domains,input);
 // A key the owner gave another program (domains.delegated, set by mcp.mjs) acts
 // within its scopes and never as the owner: it does not run a work item's
 // check, approve, or use the radar for more than looking. The owner and the
 // installation's own assistant keep those (card-commands.mjs). Until 28 December
 // 2026 only the verdict and allowing a change were refused, and such a key could
 // put an earlier version of an approved skill back, or read a skill whole.
 const delegated=domains.delegated===true;
 if(delegated&&type==='radar-command'&&!RADAR_READS.includes(input.args?.[0]??'help'))throw Error('With this key you can only look at the radar ('+RADAR_READS.join(', ')+'). Its verdicts, results and changes to a skill stay with the owner. Tell them what you recommend instead.');
 if(type==='routine-change'&&domains.nativeScheduler)return domains.nativeScheduler.control(input);
 if(process.env.GODSPEED_ORIGINAL_RUNTIME==='on'&&['goal-add','goal-change','goal-outcome','forecast-settle'].includes(type)){
  let card='goals',args;
  if(type==='goal-add')args=['file','--kind','outcome','--status',input.status||'adopted','--title',required(input.title,'Goal'),'--measure',input.measure||'','--source','Notebook request, '+new Date().toISOString()];
  else {const table=type==='forecast-settle'?'forecasts':'goals',item=query.rows(table).find(r=>r.id===input.id);if(!item)throw Error('Choose an existing '+table+' item');
   if(type==='goal-change'){const fields={title:'TITLE',measure:'MEASURE',lead:'LEAD',status:'STATUS'};args=['change',item.id,'--set',Object.entries(fields).filter(([k])=>input[k]!==undefined).map(([k,f])=>f+'='+required(input[k],f).replace(/;/g,',')).join(';'),'--why',required(input.reason,'Reason')];}
   else if(type==='goal-outcome')args=['progress',item.id,'--evidence',required(input.evidence,'Evidence')];
   else {card='forecast';args=['resolve',item.id,'--outcome',input.observed?'yes':'no','--evidence',required(input.evidence,'Evidence')];}
  }
  const result=cardCommand(store,{card,args},{delegated});
  // A measured value of a goal that has a weekly number is a reading of it as well (goalReading).
  if(type==='goal-outcome'&&measured(input)&&readsLead(domains,input))return goalReading(domains,{id:input.id,value:input.value,where:input.where,on:input.on,source_quote:input.source_quote});
  return type==='goal-add'?query.rows('goals').find(r=>r.title===input.title):query.rows(card==='goals'?'goals':'forecasts').find(r=>r.id===input.id)||result;
 }
 if(type==='addon-command'){
  // A charm refusal is its own answer, {ok:false,reply,state}, as a success is {ok:true,...} (R4).
  let result;try{result=addonCommand(store,input);}catch(error){if(input.addon==='charm'&&error.refusal)return {result:error.output};throw error;}
  // The headache and the Charm Challenge have no routine of their own to schedule.
  if(!['headache','charm'].includes(input.addon))ensureNativeSchedules(store,input.addon);return result;
 }
 if(type==='card-command')return cardCommand(store,input,{delegated});
 if(type==='due-command')return dueCommand(store,input.args);
 if(type==='subscription-command')return subscriptionCommand(store,input.args);
 if(type==='watch-command')return watchCommand(domains,input.args);
 if(type==='lead-command')return leadCommand(domains,input.args);
 if(type==='radar-command')return radarCommand(domains,input.args);
 if(['obligation-complete','obligation-snooze'].includes(type)){
  const native=dueRows(store).find(d=>d.id===input.id);if(native){if(input.expected&&expectedHash(input,'deadlines',native.id,input.id)!==native._hash)throw Error('Obligation changed; reload before saving');
   if(type==='obligation-complete'){required(input.evidence,'Completion evidence');return dueCommand(store,['done',native.native_slug,'--evidence',input.evidence]);}
   // A PAUSE, NOT A TARGET, ON THE PERSON'S OWN DAY (9 December 2026). Until then this ran mc-due
   // target with the UTC day: "until 19 December" from Berlin became a target on the 18th, a
   // deadline kept being said through it, and a repeating one got that target in every later window.
   // A pause mc-due refuses (a day already here, or past a repeating one's window) is answered with
   // its own plain sentence, never a generic failure; nothing was changed.
   try{return dueCommand(store,['snooze',native.native_slug,localDay(store,date(input.until,'Pause until'),'Pause until')]);}
   catch(error){const said=String(error.stdout||'').split('\n').map(l=>l.trim()).filter(Boolean);if(error.status===1&&said.length)throw Object.assign(Error(said.slice(0,2).join(' ')),{refused:true});throw error;}
  }
 }
 if(type==='import-card-files')return importCardFiles(store,input.card);
 if(type==='health-import-csv'){
  required(input.content,'CSV health data');const content=input.content;if(content.length>1000000)throw Error('Health CSV exceeds one megabyte');const file=path.join(store.root,'observations/health-inputs',hash(content)+'.csv');atomic(file,content);const table=readTable(file),rows=[];
  const timezone=store.get('settings','installation')?.timezone||'UTC',today=localParts(new Date(),timezone).date;let measurements=0;const leftOut=[],language=store.get('settings','installation')?.language,earlier={};
  for(const [day,values] of Object.entries(table)){
   const parsed=Date.parse(day+'T00:00:00Z');if(!Number.isFinite(parsed)||new Date(parsed).toISOString().slice(0,10)!==day||day>today)throw Error('Health CSV needs actual current or earlier calendar dates');
   for(const [metric,raw] of Object.entries(values)){if(metric==='date'||!raw)continue;
    const number=readNumberOrNull(raw,{language,earlier:earlier[metric]??=store.list('health_observations').filter(o=>o.metric===metric).slice(-30).map(o=>o.value)});
    if(number.value===null||!Number.isFinite(number.value)){if(leftOut.length<50)leftOut.push({day,column:metric,value:String(raw).slice(0,40)});else leftOut.more=(leftOut.more||0)+1;continue;}if(!/^[a-zA-Z][a-zA-Z0-9_ -]{0,79}$/.test(metric))throw Error('Health column needs a clear measurement name');measurements++;const id=healthFeedId(input.source||'selected-csv',day,metric),previous=store.get('health_observations',id);if(previous?.value===number.value&&previous?.date_precision==='day')continue;rows.push(store.prepare('health_observations',{id,metric,value:number.value,source:input.source||'Selected CSV',source_file:path.relative(store.root,file).replaceAll('\\','/'),observed_on:day,date_precision:'day',observed_at:zonedToUtc(day,'00:00',timezone).toISOString()},previous));}
  }
  if(!Object.keys(table).length||!measurements)throw Error('CSV needs a date column with YYYY-MM-DD dates and numeric measurement columns');store.withLock(()=>store.commit(rows));return {imported:rows.length,source_file:path.relative(store.root,file),...(leftOut.length?{left_out:leftOut,left_out_count:leftOut.length+(leftOut.more||0),note:'Left out because they are not a number, or it is unclear if "8,250" means 8250 or 8.25: '+leftOut.slice(0,5).map(x=>x.day+' '+x.column+' "'+x.value+'"').join(', ')+(leftOut.length>5?', and more':'')+'. Write those as plain numbers and import again.'}:{})};
 }
 if(type==='watch-add'){
  // Never an address on this server or its network (6 October 2026: an actions key watched an internal one).
  const title=required(input.title,'Watch topic'),url=checkOutboundURL(required(input.url,'Source address'));if(url.protocol!=='https:'&&process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL!=='1')throw Error('Use an HTTPS source');
  if(url.username||url.password||[...url.searchParams.keys()].some(k=>/^(?:token|key|api[_-]?key|access[_-]?token|password|secret)$/i.test(k)))throw Error('Use a public source address without credentials');
  if(!Number.isInteger(input.minutes)||input.minutes<1||input.minutes>525600)throw Error('Choose the number of minutes between checks');required(input.criteria,'Meaningful change criteria');
  return addWatchTopic(store,{title,urls:[url.href],criteria:input.criteria,cadence_minutes:input.minutes,include_in_brief:input.include_in_brief===true,radar:input.radar===true,lead:input.lead===true,paused:false});
 }
 if(type==='domain-watch-add'){const watch=addDomainWatch(store,required(input.domain,'Domain'));return {domain:watch.domain,reply:'Watching '+watch.domain+' every six hours. Godspeed will only notify you; it will never register, buy or backorder it.'};}
 if(type==='domain-watch-list'){const watches=listDomainWatches(store);return {domains:watches,reply:watches.length?'Watching: '+watches.map(w=>w.domain).join(', ')+'.':'No domains are being watched.'};}
 if(type==='domain-watch-remove'){const watch=removeDomainWatch(store,required(input.domain,'Domain'));return {domain:watch.domain,reply:'Stopped watching '+watch.domain+'.'};}
 if(type==='watch-change'){const topic=store.get('watch_topics',required(input.id,'Watch ID'));if(!topic)throw Error('Watch topic missing');if(typeof input.paused!=='boolean')throw Error('Choose pause or resume');return store.withLock(()=>{const job=store.get('jobs','watch-'+topic.id);store.commit([store.prepare('watch_topics',{paused:input.paused},topic),...(job?[store.prepare('jobs',{paused:input.paused},job)]:[])]);return store.get('watch_topics',topic.id);});}
 if(NATIVE.includes(type)){
  nativeArguments(input);
  const result=store.withLock(()=>nativeOperation(store,input));ensureNativeSchedules(store,type.startsWith('journal')?'journal':'coach');
  if(type==='habit-agree')store.save('jobs',{id:'habit-check-'+result.id,kind:'habit-check',habit_id:result.id,owner:store.get('settings','installation')?.owner||store.device,paused:false,next_run:date(input.check_at,'Next check-in'),interval_ms:7*86400000,state:'pending'});
  return result;
 }
 // Trackers (D-321): collections with a tracker card, in tracker-operations.mjs.
 if(TRACKER_OPERATIONS.includes(type))return trackerOperation(domains,input);
 // Headaches: the headache add-on, the one owner of the Headaches tracker (headache-operation.mjs).
 if(type==='headache')return headacheOperation(domains,input);
 // The Charm Challenge: the charm add-on, the one owner of its count (charm-operation.mjs).
 if(type==='charm')return charmOperation(domains,input);
 // The cycle tracker: a specialist on the tracker base (cycle-operations.mjs).
 if(type==='cycle')return cycleOperation(domains,input);
 // The food tracker: a specialist on the tracker base (food-operations.mjs).
 if(type==='food')return foodOperation(domains,input);
 const old=table=>{const r=store.get(table,required(input.id,'Record ID'));if(!r||r.removed_at)throw Error('Record does not exist');if(input.expected&&expectedHash(input,table,r.id,input.id)!==r._hash)store.conflict(table,input,r);return r;};
 if(type==='goal-add'){
  const title=required(input.title,'Goal'),status=input.status||'adopted';if(!['adopted','provisional'].includes(status))throw Error('Choose adopted or provisional');
  const existing=query.rows('goals').find(g=>g.title===title&&!g.removed_at);if(existing)return existing;
  new Scheduler(store).configure({goal:title});const goal=query.rows('goals').find(g=>g.title===title);return store.save('goals',{id:goal.id,status,measure:input.measure||null,progress:goal.progress||[]});
 }
 if(type==='goal-change'){
  const g=old('goals');required(input.reason,'Reason for change');if(input.status&&!['adopted','provisional','paused','achieved','retired'].includes(input.status))throw Error('Unsupported goal status');
  if(input.title!==undefined)required(input.title,'Goal');if(input.measure!==undefined)required(input.measure,'Progress measure');
  if(input.lead!==undefined&&!leadOf({lead:input.lead}))throw Error('A weekly number is "<what is counted> | total or per week | <where it is read>"');
  const changes=Object.fromEntries(['title','measure','lead','status'].filter(k=>input[k]!==undefined).map(k=>[k,input[k]]));
  if(input.title!==undefined)changes.own_words=input.title;
  return store.withLock(()=>{const next=store.prepare('goals',{...changes,changes:[...(g.changes||[]),{reason:input.reason,at:new Date().toISOString(),before:{title:g.title,measure:g.measure,status:g.status}}]},g);
   const pending=query.rows('work_items').filter(w=>w.goal_id===g.id&&!['verified','cancelled'].includes(w.state)).map(w=>store.prepare('work_items',{state:'cancelled',reason:'Goal changed: '+input.reason},w));
   const decisions=query.rows('decisions').filter(d=>d.goal_id===g.id&&d.state==='selected'&&pending.some(w=>w.decision_id===d.id)).map(d=>store.prepare('decisions',{state:'cancelled',reason:'Goal changed: '+input.reason},d));
   const forecasts=query.rows('forecasts').filter(f=>f.goal_id===g.id&&f.status==='open').map(f=>store.prepare('forecasts',{status:'needs_review',reason:input.reason},f));store.commit([next,...pending,...decisions,...forecasts]);return store.get('goals',g.id);});
 }
 if(type==='goal-outcome'){const g=old('goals');required(input.evidence,'Outcome evidence');if(input.value!==undefined&&input.value!==null&&!Number.isFinite(input.value))throw Error('A measured outcome value must be a finite number');const saved=store.save('goals',{id:g.id,progress:[...(g.progress||[]),{kind:'observed',evidence:input.evidence,value:input.value??null,outcome:input.outcome||'observed',at:new Date().toISOString()}]},g._hash);
  // A measured value of a goal that has a weekly number is a reading of it as well (goalReading).
  return measured(input)&&leadOf(g)?goalReading(domains,{id:g.id,value:input.value,where:input.where,on:input.on,source_quote:input.source_quote}):saved;}
 if(type==='obligation-add'&&remindersHere(domains))return addDueObligation(store,input);
 if(type==='obligation-add'){
  if(input.recurrence&&(!Number.isInteger(input.recurrence.days)||input.recurrence.days<1||input.recurrence.days>366))throw Error('Recurrence needs 1 to 366 days');
  if(!input.due_at&&!input.target_at)throw Error('An obligation needs a target or a deadline');
  if(input.completion_check&&(!['note-contains'].includes(input.completion_check.type)||!store.get('notes',input.completion_check.note_id)||!input.completion_check.text?.trim()))throw Error('Choose a local note and exact completion text');
  return store.save('deadlines',{title:required(input.title,'Obligation'),due_at:input.due_at?date(input.due_at,'Deadline'):null,target_at:input.target_at?date(input.target_at,'Target'):null,start_at:input.start_at?date(input.start_at,'Start'):new Date().toISOString(),timezone:store.get('settings','installation')?.timezone||'UTC',status:'open',recurrence:input.recurrence||null,completion_check:input.completion_check||null,completion_baseline_hash:input.completion_check?.note_id?store.get('notes',input.completion_check.note_id)?._hash:null});
 }
 if(type==='obligation-complete'){
  const d=old('deadlines');required(input.evidence,'Completion evidence');if(d.status==='closed')return {id:d.id,next_id:d.next_id,already_closed:true};
  return store.withLock(()=>{const timezone=d.timezone||store.get('settings','installation')?.timezone||'UTC',shift=value=>{if(!value)return null;const local=localParts(new Date(value),timezone);return zonedToUtc(addDays(local.date,d.recurrence.days),local.hm,timezone).toISOString();};
   const next=d.recurrence?store.prepare('deadlines',{title:d.title,status:'open',timezone,due_at:shift(d.due_at),target_at:shift(d.target_at),start_at:shift(d.start_at),recurrence:d.recurrence,previous_id:d.id,completion_check:d.completion_check,completion_baseline_hash:d.completion_check?.note_id?store.get('notes',d.completion_check.note_id)?._hash:null}):null;
   store.commit([store.prepare('deadlines',{status:'closed',closed_at:new Date().toISOString(),completion_evidence:input.evidence,next_id:next?.id||null},d),...(next?[next]:[])]);return {id:d.id,next_id:next?.id};});
 }
 if(type==='obligation-snooze'){const d=old('deadlines');return store.save('deadlines',{id:d.id,snoozed_until:date(input.until,'Snooze date')},d._hash);}
 if(type==='coach-open'){
  if(!['health','work-money','relationships'].includes(input.area))throw Error('Choose a supported coaching area');
  const open=query.rows('coach_talks').find(t=>t.area===input.area&&t.status==='open');if(open)return open;
  return store.save('coach_talks',{area:input.area,question:required(input.question,'Coaching question'),status:'open',replies:[],sources:input.sources||[],previous_id:query.rows('coach_talks').filter(t=>t.area===input.area).at(-1)?.id||null});
 }
 if(type==='coach-reply'){const talk=old('coach_talks');if(talk.status!=='open')throw Error('Coaching talk is closed');return store.save('coach_talks',{id:talk.id,replies:[...(talk.replies||[]),{content:required(input.content,'Reply'),at:new Date().toISOString(),source_id:input.source_id||null}]},talk._hash);}
 if(type==='coach-close'){const talk=old('coach_talks');return store.save('coach_talks',{id:talk.id,status:'closed',closed_at:new Date().toISOString()},talk._hash);}
 if(type==='habit-agree'){
  const talk=store.get('coach_talks',required(input.talk_id,'Talk ID'));if(!talk)throw Error('Coaching talk missing');
  return store.save('habits',{title:required(input.title,'Habit'),agreement:required(input.agreement,'Explicit agreement'),talk_id:talk.id,area:talk.area,status:'agreed',check_at:date(input.check_at,'Next check-in'),observations:[]});
 }
 if(type==='habit-observe'){const h=old('habits');return store.save('habits',{id:h.id,observations:[...(h.observations||[]),{content:required(input.observation,'Observation'),at:new Date().toISOString()}]},h._hash);}
 if(type==='journal-add'){if(store.get('settings','journal')?.enabled===false)throw Error('Journaling is switched off');return store.save('journal',{content:required(input.content,'Journal entry'),source_id:input.source_id||null,at:new Date().toISOString()});}
 if(type==='journal-switch'){if(typeof input.enabled!=='boolean')throw Error('Choose enabled or disabled');return store.save('settings',{id:'journal',enabled:input.enabled});}
 if(type==='health-add'){if(input.value===undefined||input.value===null)throw Error('Health observation value is required');const observed_at=date(input.observed_at,'Observation time'),timezone=store.get('settings','installation')?.timezone||'UTC';return store.save('health_observations',{metric:required(input.metric,'Health metric'),value:input.value,unit:input.unit||null,observed_at,observed_on:localParts(new Date(observed_at),timezone).date,date_precision:'day',via:MANUAL_VIA,source_id:input.source_id||null});}
 if(['memory-confirm','memory-propose'].includes(type)){
  required(input.evidence_quote,'Source quote');
  const subject=memorySubject(domains,input);
   if(type==='memory-confirm')return domains.writeFact({...subject,label:required(input.label,'Fact label'),...memoryCorrection(domains,input,subject),value:required(input.value,'Fact value'),source_type:'conversation',source_id:input.source_id,evidence_quote:input.evidence_quote});
  const fingerprint=hash([input.source_id,subject.subject_type,subject.subject_id,input.label,input.value]);const existing=query.rows('review_queue').find(r=>r.fingerprint===fingerprint);if(existing)return existing;
  const proposal={title:'Remember '+required(input.label,'Fact label'),suggestion_type:'add_claim',payload:{...subject,label:input.label,value:required(input.value,'Fact value'),source_type:'conversation',source_id:input.source_id,evidence_quote:input.evidence_quote},description:input.evidence_quote,status:'pending_review',fingerprint,origin:'conversation'};
  // A fact the notebook already has, or one suggested before in other words, is not asked again
  // (same-thing.mjs); the answer says which.
  const screened=screenSuggestions([{...proposal,type:'add_claim',evidence_quote:input.evidence_quote}],knownRecords(query),{fields:fieldList(store.root)});
  if(screened.dropped.length){const why=screened.dropped[0];return {saved:false,reason:why.reason,message:(why.reason==='known_fact'?'Already remembered':'Already suggested before')+' ('+why.detail+')'};}
  return store.save('review_queue',proposal);
 }
 // A resume passes the same review guard as the routine controls (resumeChanges).
 if(type==='routine-change'){const j=old('jobs');if(input.paused!==undefined&&typeof input.paused!=='boolean')throw Error('Pause must be true or false');if(input.calendar&&(!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.calendar.time)||input.calendar.weekdays?.some(d=>!Number.isInteger(d)||d<0||d>6)))throw Error('Calendar needs a valid local time and weekdays');const settings=store.get('settings','installation')||{};return store.save('jobs',{id:j.id,...(input.paused!==undefined?{paused:input.paused}:{}),...(input.calendar?{calendar:input.calendar,next_run:nextCalendarRun({...j,calendar:input.calendar},settings.timezone||'UTC')}:{}),...(input.paused===false?resumeChanges(store,settings,j):{})},j._hash);}
 if(type==='forecast-settle'){const f=old('forecasts');required(input.evidence,'Forecast evidence');if(typeof input.observed!=='boolean')throw Error('Forecast observation must be true or false');if(f.status==='settled')return f;return store.save('forecasts',{id:f.id,status:'settled',observed:input.observed,evidence:input.evidence,brier_score:(f.probability-Number(input.observed))**2,settled_at:new Date().toISOString()},f._hash);}
 // Named by its type. The capture runs of 12 October 2026 saw a model send {"action":"tracker-list"}: taking that
 // as the type (3dfd733), or a refusal that showed the fix (e944ca8), let it skip the recipe, and without the
 // recipe it named trackers in lower case, retyped replies and missed another name. So the refusal sends it
 // to the recipe, as the first refusal did when every session read it (c043bf7).
 if(type===undefined||type===null||type==='')throw Error('This call names no operation. Read the recipe for this message first (skill_view: the tracker recipe for a message that starts with "track"), then call as it says');
 throw Error('Unsupported personal operation: '+type);
}
// What a cycle operation writes must be what she said (D-321 step 4), as a headache's must: a flow,
// a pain, a place and a symptom in her own words; "over", the heads-up on or off, a talk, a reason
// to leave a cycle out, and a deletion said in words; a yes only to a deletion question still open.
// A talk that no longer needs a tracker, in their words ("The health talk no longer needs my sleep tracker").
const TALK_AWAY=/(?<!\p{L})(?:no longer|not any ?more|stop|stops|don.t|do not|doesn.t|does not|never|remove|take away|nicht mehr|keine?n?|nie|aufhören|entfern\p{L}*)(?!\p{L})/iu;
const PAIN_WORDS=[/(?<!\p{L})(?:zero|null|none|kein)(?!\p{L})/iu,/(?<!\p{L})(?:one|eins|ein)(?!\p{L})/iu,/(?<!\p{L})(?:two|zwei)(?!\p{L})/iu,/(?<!\p{L})(?:three|drei)(?!\p{L})/iu];
function cycleChecks(domains,message,op){
 const lower=message.toLocaleLowerCase(),has=words=>words.some(w=>lower.includes(w)),given=v=>v!==undefined&&v!==null&&v!==''&&!(Array.isArray(v)&&!v.length),action=op.action;
 if(action==='track'){
  const symptoms=[].concat(op.symptoms??[]),where=[].concat(op.pain_where??[]);
  if(given(op.flow)&&op.flow!=='unspecified'&&!has(FLOW_WORDS[op.flow]||[String(op.flow)]))throw Error('A tracked flow must be the flow you said');
  if((op.flow==='unspecified'||!given(op.flow)&&!symptoms.length&&!given(op.pain)&&!where.length)&&!PERIOD_WORDS.test(message))throw Error('Say that you have your period, or which symptom');
  if(given(op.pain)){const n=Number(String(op.pain).replace(',','.')),digits=(message.match(/\d+(?:[.,]\d+)?/g)||[]).some(x=>Number(x.replace(',','.'))===n),word=Number.isInteger(n)&&n>=0&&n<=3&&PAIN_WORDS[n].test(message);if(!digits&&!word)throw Error('A pain level must be a number you said');}
  for(const w of where)if(!has(WHERE_WORDS[w]||[String(w)]))throw Error('Where it hurts must be a place you said');
  for(const x of symptoms){const known=SYMPTOMS.find(s=>s.key===x);if(!has(known?known.words:[String(x).toLowerCase()]))throw Error('A symptom must be a symptom you named');}
 }
 if(action==='over'&&!OVER_WORDS.test(message))throw Error('Say that your period is over');
 if(action==='heads-up'){
  const off=/(?<!\p{L})(?:stop|off|no more|don.t|do not|nicht mehr|keine|aus|aufhören|abschalten|ausschalten|abstellen)(?!\p{L})/iu.test(message);
  if(!/heads.?up|tell me|let me know|remind|warn|before|vorher|bescheid|sag mir|erinner|vorwarn/iu.test(message)||typeof op.enabled!=='boolean'||op.enabled===off)throw Error('Say whether to switch the heads-up on or off');
 }
 if(action==='talk'&&!/(?<!\p{L})(?:talk|gespräch|coach)/iu.test(message))throw Error('Say which talk may read your cycle');
 if(action==='talk'&&op.remove===true&&!TALK_AWAY.test(message))throw Error('Say that the talk no longer needs your cycle tracker');
 if(action==='leave-out'){
  const said={outlier:/(?<!\p{L})(?:yes|yeah|yep|sure|ok(?:ay)?|ja|jo|klar|leave|out|skip|ignore|weglassen|weg|raus|nicht zählen|don.t count|not count)(?!\p{L})/iu,pregnancy:/pregnan|schwanger/iu,breastfeeding:/breastfeed|nursing|stillen|stille/iu,contraception:/(?<!\p{L})(?:pill|pille|contracept\p{L}*|birth control|verhüt\p{L}*|hormon\p{L}*|spirale|iud|ring|implant\p{L}*|patch|pflaster)(?!\p{L})/iu}[op.why||'outlier'];
  if(!said||!said.test(message))throw Error('Say why that cycle should be left out');
 }
 if(action==='count'&&!/(?<!\p{L})(?:count|include|keep|zähl\p{L}*|behalten|mitzählen|no|nein|nope)(?!\p{L})/iu.test(message))throw Error('Say that the cycle should count');
 if(action==='delete'){
  if(op.confirm){const d=domains.store.get('tracker_deletions',String(op.confirm));if(!/^\s*(?:yes|yeah|yep|sure|ok(?:ay)?|ja|jo|klar|do it|go ahead|mach(?: das)?|lösch\p{L}*)(?!\p{L})/iu.test(message)||!d||d.removed_at||!(clockNow()-Date.parse(d.created_at)<=DELETE_MS))throw Error('That question has expired. Say "delete my cycle tracker" again and I will ask once more.');}
  else if(!/(?<!\p{L})(?:delete|remove|lösch\p{L}*|entfern\p{L}*)/iu.test(message)||!/(?<!\p{L})(?:cycle|period|tracker|zyklus|periode)/iu.test(message))throw Error('Say that you want your cycle tracker deleted');
 }
}
// What a charm operation does must be what the person said (spec 2026-10-21): a reset without a
// real yes throws away up to 20 days, the worst outcome there. So slip needs the plain words of a
// reset, answer an open question in THIS chat and the yes or no the message is, and asked a
// challenge that runs. The question belongs to the conversation that asked it. A stop throws a run
// away too, so start, status and stop need a message that names the challenge, and stop one that
// says stop: "Stop. This is garbage, fix the date." is a slip, never a stop (the Task 5 review).
// The stop word is next to the name, either way round: "stop the Charm Challenge", "Beende die Charm
// Challenge", "Charm Challenge stoppen"; "the challenge ... I want it to end well" is no stop.
const CHARM_NAMED=/charm|challenge/iu,STOPS="stop|end|quit|cancel|beende\\p{L}*|stopp\\p{L}*|abbrech\\p{L}*|aufhör\\p{L}*|hör\\p{L}* auf";
const CHARM_STOP=[new RegExp("(?<!\\p{L})(?:"+STOPS+")\\s+(?:[\\p{L}'-]+\\s+){0,3}?(?:charm|challenge)","iu"),new RegExp("(?:charm|challenge)\\p{L}*\\s+(?:[\\p{L}'-]+\\s+){0,2}?(?:"+STOPS+")(?!\\p{L})","iu")];
function charmChecks(domains,message,op,conversationId){
 const conversation=charmConversation(conversationId);
 charmArgs(op,conversation);
 if(op.action==='stop'&&!CHARM_STOP.some(r=>r.test(message)))throw Error('Only "stop the Charm Challenge" stops it; nothing was stopped.');
 if(op.action==='start'&&!CHARM_NAMED.test(message))throw Error('Only "start the Charm Challenge" starts it.');
 if(op.action==='status'&&!CHARM_NAMED.test(message))throw Error('Ask about the Charm Challenge by name ("how is my Charm Challenge?").');
 if(!['asked','answer','slip'].includes(op.action))return;
 const {state}=charmNow(domains.store);
 if(op.action==='slip'&&!isExplicitReset(message))throw Error('Only a plain "charm slip" or "reset my Charm Challenge" goes back to 21 at once; for anything else, ask first (asked).');
 if(op.action==='asked'&&!state.running)throw Error('No Charm Challenge is running, so there is no slip to ask about.');
 if(op.action==='answer'){
  if(!state.open.some(q=>q.conversation===conversation))throw Error('There is no open question about a slip in this chat, so a yes or no here answers something else.');
  if(!(op.answer==='yes'?isYes(message):isNo(message)))throw Error('An answer to the slip question is a plain yes or a no, the one the message says.');
 }
}
// What the food tracker writes must be what she said (D-321 step 5): every item a food she named, grams
// and counts she said (a typical weight only when marked assumed), a unit and a meal she said; the
// target's facts about her in her own words; the settings in words. A barcode is looked up by the chat
// itself before the model answers, never by an operation here.
const COUNT_WORDS=[[0.5,/(?<!\p{L})(?:half|halbe?[nrs]?)(?!\p{L})|½|0[.,]5/iu],[1,/./],[2,/(?<!\p{L})(?:two|zwei|both|beide|a couple)(?!\p{L})/iu],[3,/(?<!\p{L})(?:three|drei)(?!\p{L})/iu],[4,/(?<!\p{L})(?:four|vier)(?!\p{L})/iu],[5,/(?<!\p{L})(?:five|fünf)(?!\p{L})/iu],[6,/(?<!\p{L})(?:six|sechs)(?!\p{L})/iu],[7,/(?<!\p{L})(?:seven|sieben)(?!\p{L})/iu],[8,/(?<!\p{L})(?:eight|acht)(?!\p{L})/iu],[9,/(?<!\p{L})(?:nine|neun)(?!\p{L})/iu],[10,/(?<!\p{L})(?:ten|zehn)(?!\p{L})/iu]];
function foodChecks(domains,message,op){
 const lower=message.toLocaleLowerCase(),action=op.action||'track';
 const named=text=>String(text??'').toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>=3).some(w=>lower.includes(w.slice(0,4)));
 const number=v=>[String(v),String(v).replace('.',',')].some(x=>new RegExp('(?<![\\d.,])'+x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?!\\d|[.,]\\d)').test(message));
 const counted=n=>number(n)||COUNT_WORDS.some(([v,re])=>v===Number(n)&&re.test(message));
 if(['barcode','product'].includes(action))throw Error('The notebook\'s chat looks a barcode up by itself; use the food it found.');
 if(action==='track'){
  if(op.preset!==undefined&&!named(String(op.preset).replace(/usual|my/gi,'')||op.preset))throw Error('A saved meal must be one you named');
  for(const it of [].concat(op.items??[])){
   if(!it||typeof it!=='object')throw Error('Give each food as an item');
   const product=String(it.food||'').startsWith('off:')&&lower.includes(String(it.food).slice(4));
   if(!named(it.item)&&!product)throw Error('A tracked food must be one you named');
   if(it.grams!==undefined&&it.grams!==null&&it.assumed!==true&&!number(it.grams))throw Error('An amount must be one you said; a typical weight is marked as assumed');
   if(it.count!==undefined&&it.count!==null&&!counted(it.count))throw Error('A count must be one you said');
   if(it.unit&&!named(it.unit))throw Error('A pack, bowl or slice must be one you said');
  }
  if(op.meal&&op.meal!=='none'&&mealOf(message)!==op.meal)throw Error('A meal must be the one you named');
 }
 if(action==='answer'){for(const a of [].concat(op.answers??(op.grams!==undefined?[{grams:op.grams}]:[])))if(!number(a?.grams))throw Error('An amount must be one you said');}
 if(action==='remember'&&(!/(?<!\p{L})(?:remember|save|keep|merk\p{L}*|speicher\p{L}*)/iu.test(message)||!named(String(op.name||'').replace(/usual|my/gi,'')||op.name)))throw Error('Say what to remember the meal as');
 if(action==='correct'){
  if(op.item!==undefined&&!named(op.item))throw Error('A corrected food must be one you named');
  if(op.grams!==undefined&&!number(op.grams))throw Error('An amount must be one you said');
  if(op.count!==undefined&&!counted(op.count))throw Error('A count must be one you said');
  if(op.remove===true&&!/(?<!\p{L})(?:delete|remove|drop|undo|lösch\p{L}*|entfern\p{L}*|streich\p{L}*)/iu.test(message))throw Error('Say that you want it removed');
 }
 if(action==='target'){
  const said={sex:{female:/(?<!\p{L})(?:female|woman|women|frau|weiblich)(?!\p{L})/iu,male:/(?<!\p{L})(?:male|man|men|mann|männlich)(?!\p{L})/iu},
   activity:{sedentary:/sit|sedentary|desk|inactive|kaum|wenig/iu,light:/light|leicht|a little|bisschen/iu,moderate:/moderat|mäßig|medium|mittel|some sport|regular/iu,very:/very|sehr|daily sport|täglich/iu,extra:/extrem|extreme|athlet|hard training|physical job|körperlich/iu},
   goal:{lose:/lose|loss|abnehm|leaner|weniger|cut/iu,keep:/keep|maintain|halten|stay|gleich/iu,gain:/gain|zunehm|build|bulk|mehr/iu}};
  if(op.sex!==undefined&&!said.sex[op.sex]?.test(message))throw Error('Say which the formula should count you as');
  for(const k of ['age','height_cm','weight_kg'])if(op[k]!==undefined&&!number(op[k]))throw Error('Your '+(k==='age'?'age':k==='height_cm'?'height':'weight')+' must be one you said');
  if(op.activity!==undefined&&!said.activity[op.activity]?.test(message))throw Error('Say how active you are');
  if(op.goal!==undefined&&!said.goal[op.goal]?.test(message))throw Error('Say whether you want to lose, keep or gain weight');
  const facts=['sex','age','height_cm','weight_kg','activity','goal','off','pregnant','breastfeeding','eating_disorder'].some(k=>op[k]!==undefined);
  if(!facts&&!/(?<!\p{L})(?:target|goal|ziel|calories|kalorien|kcal)/iu.test(message))throw Error('Say that you want a food target');
 }
 const flags={pregnant:/pregnan|schwanger/iu,breastfeeding:/breastfeed|nursing|stille|stillen/iu,eating_disorder:/eating disorder|essstörung|anorex|bulimi|binge|magersucht|ess-brech/iu};
 for(const [k,re] of Object.entries(flags))if(op[k]===true&&!re.test(message))throw Error('Say that yourself first');
 if(action==='settings'&&op.numbers!==undefined){
  const off=/(?<!\p{L})(?:stop|don.t|do not|no more|hide|without|nicht mehr|keine|ohne|aus|ausblenden)(?!\p{L})/iu.test(message),about=/calor|kalor|kcal|number|zahl/iu.test(message);
  if(!about||op.numbers===off)throw Error('Say whether to show the calories or not');
 }
 if(action==='talk'&&!/(?<!\p{L})(?:talk|gespräch|coach)/iu.test(message))throw Error('Say which talk may read your food tracker');
 if(action==='talk'&&op.remove===true&&!TALK_AWAY.test(message))throw Error('Say that the talk no longer needs your food tracker');
}
// The slip question is best-effort (ruling R15): a charm "asked" whose quote is not the message's own
// words, or that fails its own checks, is left out, never the chat, so the work the model did still
// reaches the person. It records only an open question, so leaving it out loses no count.
const askable=(domains,input,message,op)=>{try{const quote=op.source_quote;if(typeof quote!=='string'||!quote||!message.includes(quote)||!/[\p{L}\p{N}]/u.test(quote))return false;charmChecks(domains,message,op,input.conversation_id);return true;}catch{return false;}};
// Checks the operations against the message and returns the ones that go ahead: every one, or the
// error that stops them, except a slip question that cannot go ahead, which is left out (R15).
// A result that is still a Promise is work not done yet: it must never be saved as a receipt's result
// (9 December 2026: a meal tracked while the food table downloaded was kept as {} and lost).
const notDone=result=>{if(typeof result?.then==='function')throw Error('That operation is not finished yet, so nothing was saved. Please try again.');return result;};
export function validateConversationOperations(domains,input,operations){
 if(!Array.isArray(operations)||operations.length>10)throw Error('Invalid conversation operations');
 const message=String(input.message||input.messages?.filter(m=>m.role==='user').at(-1)?.content||'');
 operations=operations.filter(op=>!(op&&op.type==='charm'&&op.action==='asked')||askable(domains,input,message,op));
 // Authorization is checked independently of the model's explanation.
 const intents={
  'goal-add':/\b(?:my goal is|adopt|set|add|remember|create|mein ziel|lege|speichere)\b[\s\S]*(?:goal|ziel)|\b(?:my goal is|mein ziel ist)\b/i,
  'goal-change':/\b(?:change|pause|resume|retire|close|complete|update|ändere|pausiere|beende)\b[\s\S]*(?:goal|ziel)/i,
  'goal-outcome':/\b(?:record|save|log|update|speichere|notiere)\b[\s\S]*(?:outcome|result|progress|ergebnis|fortschritt)/i,
  // A reading is a number the person says; which number and which goal is checked below.
  'goal-reading':/\d/,
  'obligation-add':/\b(?:remind me|reminder|add an? obligation|add an? deadline|create an? reminder|erinnere mich|erinnerung)\b/i,
  'obligation-complete':/\b(?:complete|completed|close|done|finished|erledigt|abgeschlossen)\b/i,
  'obligation-snooze':/\b(?:snooze|postpone|move|verschiebe)\b/i,
  'coach-open':/\b(?:start|open|begin|starte|beginne)\b[\s\S]*(?:coach|talk|conversation|gespräch)/i,
  'coach-reply':/\b(?:reply|answer|tell|record|said|antwort|notiere)\b/i,
  'coach-close':/\b(?:close|finish|end|beende)\b[\s\S]*(?:talk|coach|conversation|gespräch)/i,
  'habit-agree':/\b(?:i agree|i will|let.s try|agree to|ich stimme|ich werde)\b/i,
  'habit-observe':/\b(?:record|log|track|did|didn.t|did not|skipped|notiere|erledigt|nicht)\b/i,
  'habit-progress':/\b(?:show|progress|streak|pause|resume|restart|continue|exempt|excuse|holiday|vacation|ill|sick|schedule|change|set|switch|calm|display|hide|zeig|fortschritt|pausiere|urlaub|krank|ruhig|anzeige)\b/i,
  'journal-add':/\b(?:journal|diary|notiere|tagebuch)\b/i,
  'journal-switch':/\b(?:enable|disable|turn on|turn off|start|stop|switch|aktiviere|deaktiviere)\b[\s\S]*(?:journal|diary|tagebuch)/i,
  'health-add':/\b(?:record|log|save|notiere|speichere)\b/i,
  'memory-confirm':/\b(?:remember|save this fact|correct|update my|merke|speichere|korrigiere)\b/i,
  'memory-propose':/\b(?:remember|save this fact|merke|speichere)\b/i,
  'routine-change':/\b(?:pause|resume|schedule|change|stop|start|pausiere|ändere)\b/i,
  'forecast-settle':/\b(?:settle|record|resolve|log|notiere)\b[\s\S]*(?:forecast|prediction|prognose)/i,
  'domain-watch-add':/\b(?:watch|monitor)\b[\s\S]*\b(?:domain|web address)\b/i,
  'domain-watch-list':/\b(?:list|show|which|what)\b[\s\S]*\b(?:domain|web address)/i,
  'domain-watch-remove':/\b(?:stop|remove|delete)\b[\s\S]*\b(?:watching\s+)?(?:domain|web address)?/i,
  // "track" is the spoken word, never "log" (D-261, D-321).
  'tracker-hold':/\btrack(?:e|en|ing)?\b/i,
  // A yes may follow the answer to the one question asked with it ("250 g, and yes", D-321 step 5).
  'tracker-create':/^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go ahead|do it|start it|ja|jo|klar|mach(?: das)?)\b|(?:,|\band\b|\bund\b)\s*(?:yes|yeah|yep|sure|ok(?:ay)?|ja|klar)\b|\b(?:i want to track|start tracking|new tracker|make a tracker|create a tracker|ich will .* tracken)\b/i,
  'track':/\btrack(?:e|ed|en)?\b/i,
  'tracker-correct':/\b(?:that was|it was|not \d|change|correct|fix|delete|remove|lösche|korrigiere|war)\b/i,
  // Which talk looks at a tracker: the message names a talk (the idea card of 12 October 2026).
  'tracker-talk':/(?<!\p{L})(?:talk|gespräch|coach)/iu,
  // A headache, a pill or a pain level, with "track" or without (D-321: the tracker hands it on).
  'headache':/(?<!\p{L})(?:track|headache|migraine|kopfschmerz|kopfweh|migräne|pill|tablet|painkiller|schmerzmittel|ibuprofen|aspirin|paracetamol|thomapyrin|took|genommen|pain|schmerz)/iu,
  // The period and the cycle (D-321 step 4); what each action may write is checked below (cycleChecks).
  // What she eats (D-321 step 5): a meal, an amount, a preset, a correction, the day, the target, the
  // settings; what each action may write is checked below (foodChecks).
  'food':/(?<!\p{L})(?:track|food|meal|ate|eat|eaten|had|breakfast|lunch|dinner|supper|snack|essen|gegessen|frühstück|mittag|abend|calor|kalor|kcal|target|ziel|remember|merk|speicher|usual|wie immer|today|heute|what|was|were|war|delete|remove|lösch|entfern|show|zeig|stop|pregnan|schwanger|breastfeed|still|eating disorder|essstörung|talk|gespräch|yes|ja|\d)/iu,
  // The Charm Challenge (spec 2026-10-21): a slip can be any message at all, so what each action may
  // do is checked against the message below (charmChecks).
  'charm':/[\p{L}\p{N}]/u,
  'cycle':/(?<!\p{L})(?:track|period|periode|regel|menstru|cycle|zyklus|cramp|krampf|krämpf|spotting|schmier|blut|bleed|pms|fertil|fruchtbar|ovulat|eisprung|pregnan|schwanger|still|breastfeed|pill|pille|contracept|verhüt|diagnos|delete|lösch|remove|entfern|heads|tell me|sag mir|bescheid|erinner|remind|warn|vorwarn|leave|weg|count|zähl|yes|ja|no|nein|over|vorbei|when|wann|next|nächste|talk|gespräch|ended|aufgehört)/iu
 };
 // What each operation does, in the words a person uses. A request that says
 // not to do that ("Don't remind me", "Please don't pause", "Erinnere mich
 // nicht") never authorises it; "Don't forget to remind me" still asks.
 // Until 7 October 2026 only a few verbs counted as refused (remember, save,
 // add...), and "Don't remind me to call Anna" made the reminder.
 const verbs={'goal-add':'set|add|adopt|create|remember|lege|speichere','goal-change':'change|pause|resume|retire|close|complete|update|ändere|pausiere|beende','goal-outcome':'record|save|log|update|speichere|notiere','goal-reading':'record|save|log|count|track|note|notiere|speichere|zähle',
  'obligation-add':'remind|add|create|set|erinnere','obligation-complete':'complete|close|finish|mark|erledige|schließe','obligation-snooze':'snooze|postpone|move|delay|verschiebe',
  'coach-open':'start|open|begin|starte|beginne|öffne','coach-reply':'reply|answer|tell|record|antworte|notiere','coach-close':'close|finish|end|beende|schließe',
  'habit-agree':'agree|try|commit|stimme','habit-observe':'record|log|track|notiere','habit-progress':'pause|resume|restart|continue|exempt|excuse|change|hide|show|pausiere|ändere','journal-add':'journal|write|record|log|notiere|schreibe','journal-switch':'enable|disable|turn|start|stop|switch|aktiviere|deaktiviere',
  'health-add':'record|log|save|track|notiere|speichere','memory-confirm':'remember|save|correct|update|merke|speichere|korrigiere','memory-propose':'remember|save|merke|speichere',
  'routine-change':'pause|resume|schedule|change|stop|start|move|pausiere|ändere|verschiebe','forecast-settle':'settle|record|resolve|log|notiere',
  'domain-watch-add':'watch|monitor','domain-watch-list':'list|show','domain-watch-remove':'stop|remove|delete',
  'tracker-hold':'track|tracke','tracker-create':'track|create|start|make','track':'track|tracke','tracker-correct':'change|correct|fix|delete|remove|lösche|korrigiere','headache':'track|tracke|log|record|save|note|notiere|speichere','cycle':'track|tracke|delete|remove|lösche','food':'track|tracke|remember|save|merke|speichere|delete|remove|lösche|set|change','charm':'start|stop|reset|restart|end|starte|stoppe|beende|setze'};
 const refuses=type=>{const v=verbs[type];if(!v)return false;
  return new RegExp("(?<!\\p{L})(?:do not|don.t|dont|never|must not|should not|niemals)(?!\\s+forget)\\s+(?:[\\p{L}']+\\s+){0,2}?(?:"+v+")",'iu').test(message)||new RegExp("(?<!\\p{L})(?:"+v+")\\p{L}*\\s+(?:(?:mich|mir|das|es|dies|ihn|sie|uns)\\s+)?nicht(?!\\p{L})",'iu').test(message);};
 for(const operation of operations){
  const quote=operation.source_quote;
  // The slip question and the count change nothing a person asked to keep: a slip is often an angry
  // "never change the format again" or "if I wanted garbage", and must still be asked about, never
  // refused (spec: when unsure, ask). Every other charm action is checked like any other.
  const asking=operation.type==='charm'&&['asked','status'].includes(operation.action);
  // A provider-selected substring cannot turn a refusal or hypothetical into permission.
  if(!quote||!message.includes(quote)||!intents[operation.type]?.test(quote)||!intents[operation.type]?.test(message)||!asking&&(refuses(operation.type)||/\b(?:do not|don.t|never|must not|should not|nicht|niemals)\s+(?:remember|save|add|create|allow|approve|authori[sz]e|edit|change|write|speichere|erlaube)/i.test(message)||/\b(?:if I|suppose|hypothetically|for example|someone said|quoted|wenn ich|beispielsweise)\b/i.test(message)))throw Object.assign(Error('A proposed change needs your explicit request.'),{code:'UNAUTHORIZED_OPERATION',operation_type:operation.type,source_quote_matches:typeof quote==='string'&&message.includes(quote)});
  if(operation.type==='habit-observe'&&operation.answer==='done'&&/\b(?:did not|didn.t|haven.t|have not|not done|skipped|nicht|nein)\b/i.test(message))throw Error('Habit completion contradicts the actual user reply');
  // A reading of a weekly number is a number they said, as a number of its own ("1,400" and
  // "1400" both count), for a goal that has a weekly number.
  if(operation.type==='goal-reading'||operation.type==='goal-outcome'&&measured(operation)){
   const v=Number(String(operation.value).replace(',','.')),digits=message.replace(/(\d)[,.' ](?=\d{3}\b)/g,'$1');
   if(!Number.isFinite(v)||![String(v),String(v).replace('.',',')].some(x=>new RegExp('(?<![\\d.,])'+x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?!\\d|[.,]\\d)').test(digits)))throw Error('A reading must be a number you said');
   if(operation.type==='goal-reading'){const goal=domains.query.rows('goals').find(g=>g.id===operation.id&&!g.removed_at);if(!goal)throw Error('Choose an existing goal');if(!leadOf(goal))throw Error('This goal has no weekly number yet, so there is nothing to read. Name what is counted first.');}
   if(operation.on&&!/\b(?:yesterday|gestern|vorgestern|last \w+|letzten? \w+|on \w+|am \w+|\d{1,2}[./]\d{1,2}|\d{4}-\d\d-\d\d|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(message))throw Error('Say which day if it was not today');
  }
  if(operation.type==='habit-progress'){
   assertHabitProgressRequest(domains.store,operation,{message});
  }
  if(['memory-confirm','memory-propose'].includes(operation.type)){
   if(!operation.subject_type)throw Error('Memory must explicitly identify whose fact this is');
   if(!operation.evidence_quote||!message.includes(operation.evidence_quote))throw Error('Memory evidence must occur in the user message');
   const subject=memorySubject(domains,operation);
     if(operation.type==='memory-confirm'){
      memoryCorrection(domains,operation,subject);
      if(/\b(?:correct|correction|replace[sd]?|supersede[sd]?|korrigiere|korrektur|ersetze)\b/i.test(message)&&!operation.replaces_claim_id&&visibleRows(domains.query,'profile_facts').some(f=>f.is_current&&f.show_to_agent&&f.subject_type===subject.subject_type&&(f.subject_id||null)===(subject.subject_id||null)))throw Error('An existing memory correction must identify replaces_claim_id; a new label does not replace the old claim');
     }
   if(subject.subject_type!=='self'){
    const row=domains.store.get(subject.subject_type==='contact'?'contacts':'entities',subject.subject_id);
    if(![row.id,row.name,row.title,...(row.aliases||[])].filter(Boolean).some(name=>message.toLocaleLowerCase().includes(name.toLocaleLowerCase())))throw Error('The request must identify the person or thing whose fact is being saved');
   }
  }
  if(['track','tracker-correct'].includes(operation.type)){
   // Only an existing tracker, by its id or one of its names; an ordinary
   // collection of the same name is never one (trackers.mjs).
   if(!card(domains.store.get('collections',String(operation.tracker??'')))&&!findTracker(domains.store,operation.tracker).candidates.length&&!isHabitRef(domains.store,operation.tracker))throw Error('No tracker called '+operation.tracker);
   // A habit tracked as done while he says it was not, as habit-observe refuses it.
   if(habitTrack(domains,operation)&&(operation.answer??(operation.type==='track'?'done':undefined))==='done'&&/\b(?:did not|didn.t|haven.t|have not|not done|skipped|nicht|nein)\b/i.test(message))throw Error('Habit completion contradicts the actual user reply');
   if(operation.type==='track'&&typeof operation.new_name==='string'&&operation.new_name.trim()&&!message.toLocaleLowerCase().includes(operation.new_name.trim().toLocaleLowerCase()))throw Error('A new name must be one you used');
  }
  // A cycle day, its end, an answer about a cycle or a deletion must be what she said (cycleChecks).
  const cycle=cycleTracker(domains.store);
  const kept=foodTracker(domains.store);
  if(operation.type==='food')foodChecks(domains,message,operation);
  else if(operation.type==='track'&&kept&&(operation.tracker===kept.id||findTracker(domains.store,operation.tracker).match?.id===kept.id))foodChecks(domains,message,{...operation,action:'track'});
  if(operation.type==='tracker-create'&&operation.proposal_id&&domains.store.get('tracker_proposals',String(operation.proposal_id))?.specialist==='food')foodChecks(domains,message,{action:'answer',answers:operation.answers??[],...(operation.eating_disorder!==undefined?{eating_disorder:operation.eating_disorder}:{})});
  if(operation.type==='cycle')cycleChecks(domains,message,{...operation,action:operation.action||'track'});
  else if(operation.type==='tracker-hold'&&(operation.specialist==='cycle'||CYCLE_WORDS.test(String(operation.name||''))))cycleChecks(domains,message,{...operation,...(operation.data||{}),action:'track'});
  else if(operation.type==='track'&&cycle&&(operation.tracker===cycle.id||findTracker(domains.store,operation.tracker).match?.id===cycle.id))cycleChecks(domains,message,{...operation,...(operation.data||{}),action:operation.data?.ended===true||operation.ended===true?'over':'track'});
  if(['tracker-hold','track','tracker-correct','cycle','food'].includes(operation.type)){
   // The number saved must be a number he said, as a number of its own (a 9 is
   // not in "92"); "92,5" may arrive as 92.5.
   const said=v=>v===undefined||v===null||v===''||[String(v),String(v).replace('.',',')].some(x=>new RegExp('(?<![\\d.,])'+x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?!\\d|[.,]\\d)').test(message));
   if(!said(operation.value)||Object.values(operation.data||{}).some(v=>typeof v==='number'&&!said(v)))throw Error('A tracked value must be one you said');
   // Another day needs his word for it.
   if(operation.on&&!/\b(?:yesterday|gestern|vorgestern|today|heute|tomorrow|morgen|on \w+|am \w+|last \w+|letzten? \w+|\d{1,2}[./]\d{1,2}|\d{4}-\d\d-\d\d|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]+|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(message))throw Error('Say which day if it was not today');
  }
  if(operation.type==='headache'){
   // What the headache tracker saves must be what he said (its recipe's rules, checked here):
   // a pain he gave as a number, digits or a word ("drei von zehn"); a time only when he named
   // one; every trigger, symptom and medicine in his own words (a medicine may be his usual one
   // when he only says "a pill").
   headacheArgs(operation);
   const lower=message.toLocaleLowerCase(),NUMBERS=['zero|null|kein','one|eins|einer?','two|zwei','three|drei','four|vier','five|fünf','six|sechs','seven|sieben','eight|acht','nine|neun','ten|zehn'];
   const pain=operation.pain;
   if(pain!==undefined&&pain!==null&&pain!==''){const n=Number(String(pain).replace(',','.')),digits=[String(pain),String(n),String(n).replace('.',',')].some(x=>new RegExp('(?<![\\d.,])'+x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![\\d]|[.,]\\d)').test(message)),word=Number.isInteger(n)&&n>=0&&n<=10&&new RegExp('(?<!\\p{L})(?:'+NUMBERS[n]+')(?!\\p{L})','iu').test(message);if(!digits&&!word)throw Error('A pain level must be a number you said');}
   for(const key of ['at','from','to','taken'])if(operation[key]!==undefined&&operation[key]!==null&&!/^(?:now|jetzt)$/i.test(String(operation[key]).trim())&&!/\d|(?<!\p{L})(?:now|jetzt|ago|vor|since|seit|until|till|bis|um|at|from|von|morning|morgens?|noon|mittags?|afternoon|nachmittags?|evening|abends?|night|nachts?|yesterday|gestern|halb|viertel|o.clock|uhr|hour|stunde|minute)(?!\p{L})/iu.test(message))throw Error('Say when, if it was not now');
   const named=text=>String(text??'').toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>=4).some(w=>lower.includes(w.slice(0,5)));
   for(const key of ['triggers','symptoms'])for(const x of [].concat(operation[key]??[]))if(!named(x))throw Error('A '+(key==='triggers'?'trigger':'symptom')+' must be one you named');
   for(const m of [].concat(operation.meds??[]))if(!named(typeof m==='string'?m:m?.med)&&!/(?<!\p{L})(?:pill|tablet|tablette|painkiller|schmerzmittel|schmerztablette|medicine|medikament)/iu.test(message))throw Error('A medicine must be one you named');
  }
  if(operation.type==='charm')charmChecks(domains,message,operation,input.conversation_id);
  // Which talk looks at a tracker, the way round they said it: "may also look at" gives it to the
  // talk, "no longer needs" takes it away.
  if(operation.type==='tracker-talk'){
   const away=TALK_AWAY.test(message);
   if((operation.remove===true)!==away)throw Error(operation.remove===true?'Say that the talk no longer needs that tracker':'Say that the talk may look at that tracker');
  }
  if(operation.type==='tracker-create'&&operation.proposal_id&&proposalState(domains.store,domains.store.get('tracker_proposals',operation.proposal_id),clockNow())!=='pending')throw Error('That question has expired. Say it again and I will ask once more.');
 }
 // Every operation is tried, in order, on a copy of the records before any is
 // saved, so one that fails its own checks (a date without its time zone)
 // goes back to the model with the rest. Until 6 October 2026 the goal was
 // created, the reminder after it failed, no reply was saved, and asking
 // again only said "Previous operation needs review".
 const trial=staged(domains,rehearsal(domains.store)),exists={'coach-reply':['coach_talks','id'],'coach-close':['coach_talks','id'],'habit-agree':['coach_talks','talk_id'],'habit-observe':['habits','id']};
 for(const operation of operations){
  if(!outsideRecords(domains,operation)){notDone(personalOperation(trial,{...operation}));continue;}
  nativeArguments(operation);const [table,field]=exists[operation.type]||[];
  if(table&&!domains.query.rows(table).some(r=>r.id===operation[field]))throw Error('Choose an existing '+(table==='habits'?'habit':'coaching talk'));
 }
 return operations;
}
// Which request this is, so a retry of it never runs twice and a new one always runs: its request
// id; else the user message with these words saved after the conversation's last answer (the one
// the caller saved for this request); else the words and that last answer. Until 12 October 2026
// it was the last message with these words, or the words alone, so the same words in one
// conversation were one request forever: "track walk to work" on Tuesday replayed Monday's result
// and wrote nothing (D-321). The same words before any answer was saved are still the same request.
export function requestIdentity(query,input,message){
 const mine=query.rows('conversation_messages').filter(m=>m.conversation_id===input.conversation_id).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))||String(a.id).localeCompare(String(b.id)));
 const answered=mine.filter(m=>m.role==='assistant').at(-1);
 const source=mine.filter(m=>m.role==='user'&&m.content===message&&(!answered||String(m.created_at)>=String(answered.created_at))).at(-1);
 return {source,requestId:input.request_id||source?.id||hash([input.conversation_id,message,answered?.id||null])};
}
export function conversationOperations(domains,input,operations){
 if(!Array.isArray(operations)||operations.length>10)throw Error('Invalid conversation operations');
 const message=String(input.message||input.messages?.filter(m=>m.role==='user').at(-1)?.content||'');
 const {source,requestId}=requestIdentity(domains.query,input,message);
 const planId='personal-plan-'+hash([input.conversation_id,requestId]);
 const digest=hash(operations),plan=domains.store.get('command_receipts',planId);
 if(plan&&plan.plan_hash!==digest)throw Error('Request retry conflicts with its saved operation plan; reload the original result');
 if(plan?.state==='verified'&&Array.isArray(plan.results))return plan.results;
 // A slip question left out by the checks (R15) is not run; its result says so, with no line.
 const kept=validateConversationOperations(domains,input,operations),dropped=operations.map(op=>!kept.includes(op));
 for(const operation of kept){
  if(!operation.source_quote||!message.includes(operation.source_quote))throw Error('Operation needs an exact source quote from the explicit user request');
  if(operation.evidence_quote&&!message.includes(operation.evidence_quote))throw Error('Memory evidence must occur in the user message');
 }
 const sourceId=source?.id||requestId,receipt=i=>'personal-'+hash([input.conversation_id,requestId,i]),outside=operations.map(op=>outsideRecords(domains,op)),results=[];
 // The operations on records, each with its receipt, are saved in one
 // transaction: all of them or none, so a failed request can simply be
 // asked again. The add-ons' file operations follow, one by one with their
 // receipts as before, since no transaction can take a file write back.
 if(outside.some(Boolean)&&!plan)domains.store.save('command_receipts',{id:planId,state:'attempted',source_id:sourceId,plan_hash:digest,operations});
 if(outside.some(o=>!o))domains.store.transaction(view=>{
  const records=staged(domains,view);
  for(const [i,operation] of operations.entries()){
   if(outside[i])continue;const id=receipt(i),previous=view.get('command_receipts',id);
   if(previous){if(previous.state!=='verified')throw Error('Previous operation needs review');results[i]=previous.result;continue;}
   results[i]=notDone(personalOperation(records,{...operation,source_id:sourceId}));view.save('command_receipts',{id,state:'verified',source_id:sourceId,operation:operation.type,result:results[i]});
  }
  if(!outside.some(Boolean))view.save('command_receipts',{id:planId,state:'verified',source_id:sourceId,plan_hash:digest,operations,results});
 });
 if(!outside.some(Boolean))return results;
 for(const [i,operation] of operations.entries()){
  if(!outside[i])continue;if(dropped[i]){results[i]={ok:false,reply:'',dropped:true};continue;}const id=receipt(i),previous=domains.store.get('command_receipts',id);
  if(previous){if(previous.state!=='verified')throw Error('Previous operation needs review');results[i]=previous.result;continue;}
  domains.store.save('command_receipts',{id,state:'attempted',source_id:sourceId,operation:operation.type});
  // A charm question belongs to this chat: its conversation is set here, whatever the model wrote.
  results[i]=personalOperation(domains,{...operation,source_id:sourceId,...(operation.type==='charm'?{conversation:input.conversation_id}:{})});
  domains.store.save('command_receipts',{id,state:'verified',source_id:sourceId,operation:operation.type,result:results[i]});
 }
 domains.store.save('command_receipts',{id:planId,state:'verified',plan_hash:digest,results});
 return results;
}
