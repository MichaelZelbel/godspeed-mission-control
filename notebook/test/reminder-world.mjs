// A SMALL MADE-UP WORLD FOR THE REMINDERS' RECORD: reminders, chats, an AI that is right or fails in every way
// one can, runs that are cut off, and time passing. test/reminder-record-property.test.mjs walks through thousands
// of these and asks every surface after every step. Run by itself it walks through a range of them:
//
//   node notebook/test/reminder-world.mjs --from 1 --count 500 [--break probe|print|late|twice|off|...] [--trace]
//
// --break takes one guard out of the product's source as it is loaded (never in the product itself), to show
// that the walk finds out. It prints one line of JSON: how many it walked, what it saw, and the first thing that
// was wrong with the number that repeats it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';

// Each guard, as the exact words it is in the source and what stands there without it.
export const GUARDS={
 // A reply that misses the made-up probe is no reading.
 probe:['core/reminder-questions.mjs',"if(!probeSeen)return refuse(","if(false)return refuse("],
 // An answer that is added or corrected later makes a new mark, also one that is exactly as long as before.
 print:['core/reminder-record.mjs',"const name=mark.id+':'+mark.print;","const name=mark.id+':'+mark.said+':'+mark.answer;"],
 // What the person typed behind a program's text is read.
 behind:['../tools/prompt-machine-openers.mjs',"if(!opener)return rest.replace(THEIR_TAGS,'');","if(!opener)return rest.replace(THEIR_TAGS,'');return '';"],
 // An exchange that was not read counts as unread whatever its date, also one that arrives days late.
 late:['core/reminder-record.mjs',"for(const mark of marks)for(const {key} of segmentsOf(mark)){","for(const mark of marks)if(!(mark.at<=Date.parse(ledger.began)))for(const {key} of segmentsOf(mark)){"],
 // A message wants a reading of the last hours and nothing unread since.
 strict:['core/reminder-record.mjs',"complete=fresh&&open===null;","complete=Number.isFinite(age);"],
 // The one line for a crowded week asks as well.
 crowd:['../tools/due.js',"const claims = new Map(soon.map((r) => [r, claimOf(r.slug, r.strip, true)]));","const claims = new Map(soon.map((r) => [r, { claim: \"open\" }]));"],
 // The rounds before this one are a claim about the chats too.
 earlier:['../tools/due.js',"r.earlier.filter((s) => plainly(claimOf(r.slug, s, strict))).length","r.earlier.length"],
 // What was found is kept until the second look settled it.
 heard:['core/reminder-record.mjs',"if(!heard.length)return null;\n const answer=","if(!heard.length||!entry.look)return null;\n const answer="],
 // An exchange counts as read only after both readings of it.
 twice:['core/reminder-record.mjs',"if(!both)loose.push(at);else for(const i of both)times[i].push(at);","if(!both)loose.push(at);else times[both[0]].push(at);"],
 // Nothing is closed on the second look alone, and with something found nothing is called open on it alone.
 off:['core/reminder-record.mjs',"(['waiting','part'].includes(a.answer)?{}:{unchecked:true})","(a.answer!=='other'?{}:{unchecked:true})"],
 open:['core/reminder-record.mjs',"(['waiting','part'].includes(a.answer)?{}:{unchecked:true})","(['waiting','part','other'].includes(a.answer)?{}:{unchecked:true})"],
 // What is closed is this very thing. Whoever knows the reminder takes another one of its kind for it.
 thing:['core/reminder-questions.mjs',"{ok:true,agrees:answer==='same'}","{ok:true,agrees:true}"],
 // When more was found than one look can be shown, the words that may settle it are shown first, and when not even all
 // of those could be shown, it is not called open.
 chosen:['core/reminder-record.mjs',"found.sort((a,b)=>decisive.has(b)-decisive.has(a))","found"],
 unseen:['core/reminder-record.mjs',"if(unseen)answers[w.from]=","if(false)answers[w.from]="],
 // And when anything newer than the words that say it is done could not be shown, it is not closed.
 newer:['core/reminder-record.mjs',"if(newer)answers[w.from]=","if(false)answers[w.from]="],
 // A quote must stand word for word in the exchange it is given for.
 quote:['core/reminder-questions.mjs',"if(!who)return refuse('A quote did not","if(!exchange)return refuse('A quote did not"],
 // Words from before a round began are about another round unless they name this one.
 rounds:['core/reminder-questions.mjs',"if(key.repeats&&exchange.day&&window.from&&exchange.day<window.from){","if(false){"],
 // A machine whose chats stopped arriving is said in every message.
 silent:['core/reminder-record.mjs',"silent:off?[]:silentMachines(root,now,marks),","silent:[],"],
 // What was said before a closing was put back never closes it again.
 reopen:['core/reminder-record.mjs',"const counts=(back,item)=>!back.exchanges.has(item.ex)&&(item.at===null||item.at>back.at);","const counts=()=>true;"],
};
const option=(name,otherwise)=>{const at=process.argv.indexOf(name);return at>0?process.argv[at+1]:otherwise;};
const alone=import.meta.url===pathToFileURL(process.argv[1]||'').href;
const here=new URL('../',import.meta.url);
if(alone&&option('--break','')){
 const [file,was,without]=GUARDS[option('--break')],url=new URL(file,here).href;let found=false;
 registerHooks({load(asked,context,next){
  const loaded=next(asked,context);if(asked.split('?')[0]!==url)return loaded;
  const source=String(loaded.source??fs.readFileSync(new URL(url),'utf8'));
  if(source.split(was).length!==2)throw Error('This guard is not in '+file+' in these words any more: '+was);
  found=true;return {...loaded,source:source.replace(was,()=>without)};
 }});
 process.on('exit',()=>{if(!found){console.error('The guard was never loaded: '+file);process.exitCode=3;}});
}
const {Store,hash}=await import(new URL('core/records/store.mjs',here).href);
const {readReminderRecord,createReminderGate}=await import(new URL('core/reminder-record.mjs',here).href);
const {PROBES}=await import(new URL('core/reminder-questions.mjs',here).href);
const {composeNowNote,nowDeadlines}=await import(new URL('core/now-note.mjs',here).href);
const {createDueCommands}=createRequire(import.meta.url)('../../tools/due.js');

// ---------------------------------------------------------------- the pieces
const TRACE=alone&&process.argv.includes('--trace');
// These worlds are thrown away: nothing in them has to survive a power cut, and waiting for the disk is most of the time.
if(alone){fs.fsyncSync=()=>{};process.env.GODSPEED_DEVICE='desk';}
// A seeded source of chance, so that a number names a whole world.
export function chance(seed){let a=seed>>>0;const next=()=>{a=(a+0x6D2B79F5)|0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)/4294967296;};
 return {next,int:n=>Math.floor(next()*n),pick:list=>list[Math.floor(next()*list.length)],odds:p=>next()<p};}

// A notebook that lives in memory, with the parts of the store these programs use. Thousands of worlds on a real
// disk would take an hour; the real store has its own tests in reminder-record.test.mjs.
class MemoryStore{
 constructor(root){this.root=root;this.state=path.join(root,'.godspeed');this.device='desk';this.lockWaitMs=0;this.records=new Map();this.before=()=>{};}
 ofType(type){return [...this.records.values()].filter(r=>r.type===type);}
 list(type,{removed=false}={}){return structuredClone(this.ofType(type).filter(r=>removed||!r.removed_at));}
 get(type,id){const r=this.records.get(type+'/'+id);return r?structuredClone(r):null;}
 prepare(type,value,old=null){return Store.prototype.prepare.call(this,type,value,old);}
 commit(records,{removeKeys=[]}={}){this.before();for(const r of records)this.records.set(r.type+'/'+r.id,{...structuredClone(r),_hash:hash(JSON.stringify(r))});for(const key of removeKeys)this.records.delete(key);}
 save(type,value){const r=this.prepare(type,value,value.id?this.get(type,value.id):null);this.commit([r]);return r;}
 withLock(fn){if(this.holding)throw Error('The lock is never entered twice');this.holding=1;try{return fn();}finally{this.holding=0;}}
 withLockSoon(fn){return this.withLock(fn);}
 async withLockAsync(fn){return this.withLock(fn);}
 scan(){}
}

const DAY=86400000,iso=at=>new Date(at).toISOString(),dayOf=at=>iso(at).slice(0,10),plus=(day,n)=>dayOf(Date.parse(day+'T12:00:00Z')+n*DAY);
const TITLES=['Paint the garden fence','Hand in the crossword prize form','Bring the kiln to the repair shop','Order the brass hinges','Send the choir list to Odette','Renew the harbour permit','Water the allotment of Bertil','Return the slide projector','Sign the beehive insurance','Book the ferry to Vlissing'];
const A=['amber','quiet','seventh','crooked','paper','winter','copper','hollow','striped','velvet'],B=['otter','lantern','bucket','violin','ladder','pebble','saddle','turnip','compass','feather'];
const FILLER='We also talked about the weather, the colour of the shutters and a recipe with lentils that nobody finished. ';
// What a program writes before the person's own words, in the same message. (The last is one of our own headings.)
const BEFORE=['Base directory for this skill: /home/skills/journal\n\n# Journal\nWrite down what is said.\n\nARGUMENTS: ','[System note: the turn before this was cut off [after 3 minutes]. The interrupted request was:]\n\n',
 '# AGENTS.md instructions for home\n\n<INSTRUCTIONS>\nBe brief.\n</INSTRUCTIONS><environment_context>\n  <cwd>home</cwd>\n</environment_context>\n','<task-notification>\n<summary>A job has ended</summary>\n</task-notification>\n','[DONE] '];
const STILL='I am still looking into it, one moment please. '.padEnd(140,'.');
// The line for a machine whose chats stopped arriving.
const QUIET=/The chats from attic last arrived on [^.]+\. What you finished there since then is not known here\./g;
const SEEN=['open','told','unknown','closed','ticked','cut','skipped','silent','overlooked','doubted','chatter','another'];
const HEDGE=/already be done|not checked|you said|your assistant wrote|You did your part|something was said about it/;

// What a made-up sentence means, which only this world and its AI know. The sentence never names the reminder.
//   kind: done | called_off | waiting | part | undone | plan (which says nothing of how far it is) | another (another
//   thing of the same kind is done, which says nothing of this one); windows: the first days of the rounds it is about
class World{
 constructor(seed){
  this.r=chance(seed);this.seed=seed;this.now=Date.parse('2027-03-01T07:00:00Z')+this.r.int(40)*DAY;this.root=fs.mkdtempSync(path.join(os.tmpdir(),'reminder-world-'));
  fs.mkdirSync(path.join(this.root,'.godspeed'));fs.mkdirSync(path.join(this.root,'prompts','archive'),{recursive:true});
  fs.writeFileSync(path.join(this.root,'.godspeed','provider.json'),'{}');
  this.store=new MemoryStore(this.root);this.rows=[];this.means=new Map();this.putBack=[];this.count=0;this.seen=Object.fromEntries(SEEN.map(key=>[key,0]));
  // What a reading overlooked once (no sentence is overlooked twice), and the reminders a second look was wrong about
  // or could not be shown everything about.
  this.overlooked=new Set();this.misjudged=new Set();
  const titles=[...TITLES].sort(()=>this.r.next()-0.5).slice(0,1+this.r.int(this.r.odds(0.25)?6:3));
  this.reminders=titles.map((title,i)=>({slug:'thing-'+(i+1),title}));
  for(const m of this.reminders)this.add(m);
  // In some worlds each machine writes down when its collector last ran, and the attic was used on most days so far.
  if(this.r.odds(0.4)){
   this.attic={dead:'',good:0};
   for(let d=1;d<=13;d++)if(this.r.odds(0.75))this.rows.push({id:'old-'+d,at:iso(this.now-d*DAY).slice(0,19),machine:'attic',tool:'chat',project:'home',text:'Please sort these names.',answer:'Sorted.'});
  }
 }
 // ---- the collectors: what was said on a machine is in the archive once its collector ran. The attic's can die, and
 // then it either stays away or fails every hour, while the person goes on talking there.
 collect(){
  if(!this.attic)return this.write();
  const {attic}=this,folder=path.join(this.root,'prompts','archive','status'),second=at=>iso(at).slice(0,19)+'Z';fs.mkdirSync(folder,{recursive:true});
  const ran=(machine,at,ok=true)=>fs.writeFileSync(path.join(folder,machine+'.json'),JSON.stringify({at:second(at),machine,ok,error:ok?null:'no working python'}));
  ran('desk',this.now);
  // The other machines see a living one's file up to a day late.
  if(!attic.dead){attic.good=Date.parse(second(this.now-this.r.int(25*3600000)));ran('attic',attic.good);for(const row of this.rows)row.unfiled=false;}
  if(attic.dead==='fails')ran('attic',this.now,false);
  this.write();
 }
 dies(){
  const {attic}=this;if(attic.dead){attic.dead='';return;}
  attic.good=this.now;this.collect();attic.good=Date.parse(iso(this.now).slice(0,19)+'Z');attic.dead=this.r.pick(['stays away','fails']);
  if(attic.dead==='stays away')fs.writeFileSync(path.join(this.root,'prompts','archive','status','attic.json'),JSON.stringify({at:iso(attic.good).slice(0,19)+'Z',machine:'attic',ok:true}));
 }
 // Whether a message must say that the attic's chats stopped arriving.
 mustSay(){
  if(!this.attic?.dead)return false;
  const chats=this.filed().filter(r=>r.machine==='attic').map(r=>Date.parse(r.at+'Z')).filter(at=>at<=this.now),last=this.attic.dead==='fails'?Math.max(...chats):this.attic.good,age=this.now-this.attic.good;
  return (this.attic.dead==='fails'||age>26*3600000&&age<14*DAY)&&new Set(chats.filter(at=>at<=last&&at>last-14*DAY).map(dayOf)).size>=7;
 }
 filed(){return this.rows.filter(r=>!r.unfiled);}
 // ---- the reminders
 commands(args,more={}){process.env.GODSPEED_NOW=iso(this.now);return createDueCommands({root:this.root,commandArgs:args,date:dayOf(this.now),store:this.store,copy:false,...more});}
 run(...args){const out=[],log=console.log;console.log=(...a)=>out.push(a.join(' '));try{this.commands(args).run();}finally{console.log=log;}return out.join('\n');}
 add(m){
  const today=dayOf(this.now),from=plus(today,this.r.pick([-20,-3,0,0,2,9])),kind=this.r.pick(['deadline','deadline','target','monthly','weekly']);
  m.repeats=kind==='monthly'||kind==='weekly';
  const args=['add',m.slug,'--title',m.title,'--done-when','it is finished','--from',from];
  if(kind==='target')args.push('--target',plus(from,3+this.r.int(20)));
  else args.push('--to',plus(from,kind==='weekly'?4:kind==='monthly'?20:3+this.r.int(40)),'--cost','a fee');
  if(m.repeats)args.push('--repeats',kind);
  m.began=[today,from].sort()[0];
  const said=this.run(...args);if(!/^Made /.test(said))throw Error(said);
 }
 page(m){return this.store.list('deadlines').find(d=>d.native_slug===m.slug);}
 closings(){const back=new Set(this.store.list('event_corrections').filter(c=>c.patch.removed_at).map(c=>c.moment_id));return this.store.list('moments').filter(x=>x.obligation_kind&&!back.has(x.id));}
 openWindows(m){
  const mine=this.closings().filter(x=>x.deadline_id==='due-'+m.slug);if(mine.some(x=>x.obligation_kind==='drops'))return [];
  return this.page(m).windows.map(w=>w.start).filter(from=>!mine.some(x=>x.obligation_window===from));
 }
 // ---- the chats
 phrase(m,at,kinds=['done','done','done','done','waiting','part','undone','plan','called_off','another']){
  // Nothing is said about a thing before it began: that is before what the reading promises to have read.
  if(dayOf(at)<m.began)return null;
  const today=dayOf(at),all=this.page(m).windows.map(w=>w.start),begun=all.filter(from=>from<=today),open=this.openWindows(m);
  const words=this.r.pick(A)+' '+this.r.pick(B)+' '+(++this.count);
  const kind=this.r.pick(kinds);
  let windows=m.repeats?(begun.length?[begun.at(-1)]:[]):[all[0]],named='';
  if(m.repeats&&open.length&&this.r.odds(0.4)){const one=this.r.pick(open);windows=[one];if(one>today)named=' for the round of '+one;}
  if(m.repeats&&this.r.odds(0.2)&&begun.length)windows=begun;
  if(!windows.length)return null;
  const text='the '+words+' matter '+{done:'is settled',waiting:'lies with them now',part:'is half way',undone:'came back to me',plan:'can wait until Monday',called_off:'will not happen',another:'of the other one is settled'}[kind]+named;
  this.means.set(text,{slug:m.slug,kind,windows,named:named.trim(),...(kind==='another'?{mixed:this.r.odds(0.7)}:{})});return text;
 }
 talk(){
  const m=this.r.pick(this.reminders),at=this.now-(this.r.odds(0.25)?this.r.int(6*DAY):0),words=this.r.odds(0.6)?this.phrase(m,at):null;
  const row={id:'row-'+(this.rows.length+1),at:iso(at).slice(0,19),machine:this.r.pick(['desk','attic']),tool:'chat',project:'home',text:this.r.pick(['What is a good knot for a hammock?','Please sort these names.','Thanks, next question.']),answer:this.r.odds(0.7)?this.r.pick(['Here you are.','Sorted.','A bowline.',STILL]):''};
  const calledOff=words&&this.means.get(words).kind==='called_off';
  if(words){
   const long=this.r.odds(0.12)?FILLER.repeat(40+this.r.int(120)):'';
   if(this.r.odds(0.5)||calledOff)row.text=(this.r.odds(0.3)?this.r.pick(BEFORE):'')+(long+row.text+' By the way, '+words+'. '+long).trim();else row.answer=(long+'I looked: '+words+'. '+long).trim();
  }else if(this.r.odds(0.2)){
   // A program wrote this into the person's place: it lists the reminder as finished, and nobody said so.
   row.text='Stop hook feedback: finished or closed: '+m.title;
  }
  if(this.attic?.dead&&row.machine==='attic')row.unfiled=true;
  this.rows.push(row);this.write();
  // No two things are said in the same second, so "the last word" is always one of them.
  this.now+=1000*(1+this.r.int(90));
 }
 // So much talk about one reminder that one look cannot be shown all of it. 'started': it is done, or something only
 // sounds as if it were, and then come words that say no more than that it was started. 'done': it is done, and all the
 // talk after it sounds as if it might be. 'came back': after such talk it is done, and then, in another conversation,
 // it came back.
 chatter(){
  const m=this.r.pick(this.reminders),words=this.phrase(m,this.now,['done']);if(!words)return;
  const {slug,windows}=this.means.get(words),how=this.r.pick(['started','done','came back']),state=how==='started'?how:'done';this.seen.chatter++;if(how==='came back')this.misjudged.add(slug);
  const say=(text,project='home')=>{this.rows.push({id:'row-'+(this.rows.length+1),at:iso(this.now).slice(0,19),machine:'desk',tool:'chat',project,text:'By the way, '+text+'.',answer:'Sorted.'});this.now+=1000;};
  const tell=(what,meaning)=>{const text='the '+this.r.pick(A)+' '+this.r.pick(B)+' '+(++this.count)+' matter '+what;this.means.set(text,{slug,windows,named:'',...meaning});return text;};
  if(how==='started'&&this.r.odds(0.5))say(tell('was nearly settled',{kind:'plan',state:'done'}));
  else if(how!=='came back'){say(words);this.misjudged.add(slug);}
  for(let i=0;i<62;i++)say(tell('was talked about',{kind:'plan',state}));
  if(how==='came back'){say(words);say(tell('came back to me',{kind:'undone'}),'garden');}
  this.write();
 }
 answerLater(){
  const row=this.r.pick(this.rows.filter(r=>(!r.answer||r.answer===STILL)&&!(this.attic?.dead&&r.machine==='attic')));if(!row)return;
  const words=this.r.odds(0.7)?this.phrase(this.r.pick(this.reminders),Date.parse(row.at+'Z')):null;
  // A corrected answer is as long as the one that stood there.
  row.answer=(words&&this.means.get(words).kind!=='called_off'?'All right: '+words+'.':'All right.').padEnd(row.answer.length,'.');this.write();
 }
 write(){for(const machine of ['desk','attic'])fs.writeFileSync(path.join(this.root,'prompts','archive',machine+'-2027-03.jsonl'),this.filed().filter(r=>r.machine===machine).map(r=>JSON.stringify(r)).join('\n')+'\n');}
 // ---- what the chats really say about one round now: the meaning of the last words about it since it was put back
 truth(slug,from){
  const since=Math.max(-Infinity,...this.putBack.filter(p=>p.slug===slug&&(!p.from||p.from===from)).map(p=>p.at));let last=null;
  for(const row of this.filed()){
   const at=Date.parse(row.at+'Z');if(!(at>since))continue;
   for(const text of [row.text,row.answer])for(const [words,m] of this.means)if(m.slug===slug&&!['plan','another'].includes(m.kind)&&m.windows.includes(from)&&text.includes(words)&&(!last||at>=last.at))last={...m,at,words,row};
  }
  return last;
 }
 // ---- the AI: right, unless `fails` picks something else for this call
 ai(fails){
  // Some answer everything with nothing for as long as they are asked.
  const empty=this.r.odds(fails/3),bad=()=>empty?'empty':this.r.odds(fails)?this.r.pick(['throws','garbage','empty','no probe','wrong quote','wrong quote','half','wrong round','wrong round','wrong round','overlooks','overlooks','says other','says other','calls it done','calls it done']):'';
  return async({system,prompt})=>{
   const asked=JSON.parse(prompt),bug=bad();if(this.store.holding)throw Error('The AI was asked while the workspace was held');
   if(bug==='throws')throw Error('no answer');if(bug==='garbage')return {text:'I am sorry, I cannot {help}'};
   return {text:(this.r.odds(0.3)?'```json\n':'')+JSON.stringify(asked.reminders?this.find(asked,bug):asked.windows?this.settle(asked,bug):asked.sentence?this.which(asked,bug):asked.happened?this.same(asked,bug):this.doubt(asked,bug))};
  };
 }
 find({reminders,exchanges},bug){
  if(bug==='empty')return {items:[]};
  const items=[],missed=new Set();
  for(const e of exchanges){
   const probe=PROBES.find(p=>p.says===e.person&&p.reply===e.assistant);
   if(probe){if(bug!=='no probe'&&bug!=='half')items.push({reminder:reminders.find(r=>r.what===probe.title).id,exchange:e.id,state:'done',quote:probe.says.slice(0,40).replace(/\s\S*$/,'')});continue;}
   for(const [words,m] of this.means)for(const side of [e.person,e.assistant])if(side?.includes(words)){
    const r=reminders.find(r=>this.reminders.find(x=>x.title===r.what)?.slug===m.slug);
    if(r&&bug==='overlooks'&&!this.overlooked.has(words)){missed.add(words);continue;}
    if(r&&!(bug==='half'&&this.r.odds(0.7)))items.push({reminder:r.id,exchange:e.id,state:m.state||{undone:'started',part:'started',another:'done',plan:this.r.pick(['done','started'])}[m.kind]||m.kind,quote:bug==='wrong quote'?'the thing is all done':words});
   }
  }
  for(const words of missed)this.overlooked.add(words);this.seen.overlooked+=missed.size;
  return {items};
 }
 // The last words in `exchanges` about one round of a reminder, of these kinds.
 lastWords(exchanges,slug,from,kinds=['done','called_off','waiting','part','undone']){
  let last=null;for(const e of exchanges)for(const [words,m] of this.means)if(m.slug===slug&&kinds.includes(m.kind)&&m.windows.includes(from)&&(e.person?.includes(words)||e.assistant?.includes(words)))last={e,words,m};
  return last;
 }
 settle({reminder,windows,exchanges},bug){
  const slug=this.reminders.find(x=>x.title===reminder.what).slug;
  if(bug==='empty'||bug==='half')return {answers:windows.slice(1).map(w=>({window:w.id,answer:'other'}))};
  return {answers:windows.map(w=>{
   const from=w.first_day,after=w.last_exchange_before_that?exchanges.findIndex(e=>e.id===w.last_exchange_before_that):-1;
   let last=this.lastWords(exchanges.slice(after+1),slug,from);
   // It can be wrong about what was said, in the best of forms: "nothing" for a thing that is done, and "done" for a plan.
   if(bug==='says other'&&last&&last.m.kind!=='undone'){this.misjudged.add(slug);return {window:w.id,answer:'other'};}
   const taken=bug==='calls it done'&&this.lastWords(exchanges.slice(after+1),slug,from,['plan','part','waiting','undone']);
   if(taken){this.misjudged.add(slug);return {window:w.id,answer:'finished',exchange:taken.e.id,quote:taken.words,named:taken.m.named};}
   // Words about another thing of its kind are mostly taken for this one, by this look and by its check: both know the reminder.
   const mixed=this.lastWords(exchanges.slice(after+1),slug,from,['done','called_off','waiting','part','undone','another']);
   if(mixed?.m.mixed){this.misjudged.add(slug);return {window:w.id,answer:'finished',exchange:mixed.e.id,quote:mixed.words,named:mixed.m.named};}
   // Now and then it takes words from before a round for that round, although they name none. (Whether words that
   // name a round name this one is the AI's to judge; the product can only ask that they stand there.)
   if(!last&&['wrong round','says other','calls it done'].includes(bug))exchanges.forEach((e,i)=>{if(i<=after||!(e.day<from))return;for(const [words,m] of this.means)if(m.slug===slug&&m.kind==='done'&&!m.named&&(e.person?.includes(words)||e.assistant?.includes(words)))last={e,words,m};});
   if(!last)return {window:w.id,answer:'other',exchange:'',quote:''};
   if(last.m.kind==='undone')return {window:w.id,answer:'other'};
   return {window:w.id,answer:{done:'finished',called_off:'called_off',waiting:'waiting',part:'part'}[last.m.kind],exchange:last.e.id,quote:bug==='wrong quote'?'everything is finished here':last.words,left:last.m.kind==='part'?'the second half':'',named:last.m.named};
  })};
 }
 // The check is honest about what was said. Words about another round still fool it half the time, and it never asks
 // whether a quote stands there: both are the product's to see.
 doubt({reminder,because,exchanges},bug){
  if(bug==='empty')return {};
  const last=this.lastWords(exchanges,this.reminders.find(x=>x.title===reminder.what).slug,reminder.first_day);
  if(because){
   const meant=[...this.means].find(([words])=>because.sentence.includes(words))?.[1],off=meant?.kind==='another'?true:meant&&!['done','called_off'].includes(meant.kind)?false:['done','called_off'].includes(last?.m.kind)||!last&&!!meant&&this.r.odds(0.5);
   if(!off)this.seen.doubted++;return {answer:off?'take_off':'keep'};
  }
  if(!last||last.m.kind==='undone')return {answer:'say_it'};
  this.seen.doubted++;return {answer:'careful',exchange:last.e.id,quote:bug==='wrong quote'?'it was settled long ago':last.words};
 }
 // Somebody who is not told the reminder says what the sentence is about, and then that is compared. Now and then it
 // cannot tell, also for the thing itself.
 which({sentence},bug){return bug==='empty'?{thing:''}:{thing:sentence.words,named:[sentence.words,...(bug==='wrong quote'?['the thing is all done']:[])]};}
 same({reminder,happened},bug){
  if(bug==='empty')return {};
  const meant=[...this.means].find(([words])=>happened.what.includes(words))?.[1],another=meant?.kind==='another';
  if(another)this.seen.another++;else if(bug==='half'){this.misjudged.add(this.reminders.find(x=>x.title===reminder.what).slug);return {answer:'cannot_tell'};}
  return {answer:another?this.r.pick(['different','cannot_tell']):'same'};
 }
 // ---- reading, perhaps cut off somewhere between two writes
 async read({fails=this.r.pick([0,0,0.2,0.5,0.9]),cut=this.r.odds(0.2),maxCalls=this.r.pick([1,3,8,40])}={}){
  process.env.GODSPEED_NOW=iso(this.now);const before=new Set(this.closings().map(x=>x.id));
  let steps=cut?this.r.int(25):Infinity;const died=Error('cut off');
  const step=()=>{if(--steps<0){this.seen.cut++;throw died;}return 0;};
  this.store.before=()=>{if(steps<=0)throw died;};
  try{await readReminderRecord({root:this.root,store:this.store,model:this.ai(fails),now:new Date(this.now),timezone:'UTC',terms:[],maxCalls,random:this.r.next,clock:cut?step:()=>0});}
  catch(error){if(error!==died)throw error;}
  finally{this.store.before=()=>{};}
  this.cameBack(this.closings().filter(x=>!before.has(x.id)&&x.obligation_kind==='closes'&&x.shown_by));
 }
 // None of these closings was made while a later word about the same round was known that says it came back.
 cameBack(closings){
  const known=closings.length?JSON.parse(fs.readFileSync(path.join(this.root,'.godspeed','reminder-record.json'),'utf8')).reminders:{};
  for(const x of closings){
   const slug=x.deadline_id.slice(4),at=Date.parse(this.rows.find(r=>r.id===x.shown_by.exchange)?.at+'Z');
   for(const item of known[slug]?.items||[])for(const [words,m] of this.means)if(item.at>at&&m.kind==='undone'&&m.slug===slug&&m.windows.includes(x.obligation_window)&&item.quote.includes(words))throw Object.assign(Error('It was closed although it was known that it came back'),{more:{slug,evidence:x.evidence,words}});
  }
 }
 // ---- what every surface says now, each piece with the reminder it is about, the round it means and the whole message
 surfaces(){
  const out=[],today=dayOf(this.now),rows=this.commands([]).stateRows(today),strict=this.commands([]).stateRows(today,false,{strict:true});
  const byTitle=line=>this.reminders.find(m=>line.includes(m.title)),round=new Map(rows.map(r=>[r.slug,r.firstDay]));
  const lines=(from,text)=>{for(const line of text.split('\n')){const m=byTitle(line);if(m&&!/^(DONE|CALLED OFF|TICKED OFF)\b/.test(line))out.push({from,slug:m.slug,round:round.get(m.slug),text:line,whole:text});}};
  for(const r of rows)if(r.sentence)out.push({from:'a screen',slug:r.slug,round:r.firstDay,text:r.sentence,claim:r.claim,whole:r.silent||''});
  for(const r of strict)if(r.sentence)out.push({from:'a message',slug:r.slug,round:r.firstDay,text:r.sentence,claim:r.claim,whole:r.silent||''});
  lines('mc-due',this.run('list'));
  lines('the Now note',composeNowNote({day:today,...nowDeadlines(this.store,today,new Date(this.now))},{max:5000}).text);
  const state=this.run('state');for(const r of rows)if(r.sentence)out.push({from:'mc-due state',slug:r.slug,round:r.firstDay,text:state.split('\n').find(l=>new RegExp('\\b'+r.slug+'\\b').test(l)),whole:state});
  // `today` last: it writes down what it said.
  const said=this.run('today');lines('mc-due today',said);this.seen.ticked+=(said.match(/^(TICKED|CALLED) OFF/gm)||[]).length;
  return out;
 }
 check(){
  const wrong=(what,more)=>{throw Object.assign(Error(what),{more});};
  this.collect();const must=this.mustSay();
  for(const s of this.surfaces()){
   const quiet=(s.whole.match(QUIET)||[]).length;if(quiet!==Number(must))wrong(s.from+(must?' says '+quiet+' times, not once, that the chats from the attic stopped arriving':' says that the chats from the attic stopped arriving, and they did not'),{text:s.text,attic:this.attic,now:iso(this.now)});
   const hedged=HEDGE.test(s.text)&&!/^OPEN /.test(s.text);this.seen[!hedged?'open':s.claim==='unknown'||/already be done|not checked/.test(s.text)&&!/said|wrote/.test(s.text)?'unknown':'told']++;if(must&&!hedged)this.seen.silent++;
   const truth=this.truth(s.slug,s.round);
   if(!hedged&&truth&&truth.kind!=='undone')wrong(s.from+' calls it open although the chats say otherwise',{text:s.text,round:s.round,truth});
   const before=s.text.match(/And (\d+) earlier one/);
   if(before){const silent=this.openWindows(this.reminders.find(m=>m.slug===s.slug)).filter(from=>from!==s.round&&!(this.truth(s.slug,from)&&this.truth(s.slug,from).kind!=='undone'));if(Number(before[1])>silent.length)wrong(s.from+' says of an earlier round that nothing was said about it',{text:s.text});}
  }
  // How often a round in the middle is still open while a later one is closed (the round somebody forgot to close).
  for(const m of this.reminders)if(m.repeats){const open=this.openWindows(m)[0];if(open&&this.closings().some(x=>x.deadline_id==='due-'+m.slug&&x.obligation_window>open))this.seen.skipped++;}
  for(const x of this.closings()){
   if(x.source!=='the record of your chats')continue;
   const slug=x.deadline_id.slice(4),row=this.rows.find(r=>r.id===x.shown_by?.exchange),m=row&&[...this.means].find(([words,m])=>m.slug===slug&&x.evidence.includes(words)&&(row.text.includes(words)||row.answer.includes(words)))?.[1];
   if(!m||!['done','called_off'].includes(m.kind)||x.obligation_kind==='closes'&&!m.windows.includes(x.obligation_window))wrong('It was closed although no chat says so',{evidence:x.evidence,window:x.obligation_window,slug,means:m});
   if(this.putBack.some(p=>p.slug===slug&&(!p.from||p.from===x.obligation_window)&&Date.parse(row.at+'Z')<=p.at))wrong('It was put back, and the same words closed it again',{evidence:x.evidence});
  }
 }
 async step(){
  const m=this.r.pick(this.reminders),what=this.r.pick(['talk','talk','talk','read','read','read','time','time','answer','person']);
  if(this.attic&&this.r.odds(0.2))this.dies();
  if(TRACE)console.error(this.doing,what,this.attic?.dead||'',iso(this.now),what==='person'?m.slug:'');
  if(what==='talk')this.talk();
  else if(what==='answer')this.answerLater();
  else if(what==='read')await this.read();
  else if(what==='time')this.now+=this.r.pick([20*60000,2*3600000,5*3600000,DAY,DAY,3*DAY,12*DAY,31*DAY]);
  else if(this.r.odds(0.4)){
   const closed=this.closings().filter(x=>x.deadline_id==='due-'+m.slug);if(!closed.length)return;
   const last=closed.sort((a,b)=>a.created_at.localeCompare(b.created_at)).at(-1);
   if(/^Put back/.test(this.run('reopen',m.slug)))this.putBack.push({slug:m.slug,from:last.obligation_kind==='drops'?'':last.obligation_window,at:this.now});
   this.now+=1000;
  }else if(this.r.odds(0.5))this.run('done',m.slug);
  else this.run('snooze',m.slug,plus(dayOf(this.now),2));
 }
 // With an AI that answers and time to read, every round the chats call done is closed and the rest may be called open.
 async settleAll(){
  for(let i=0;i<4;i++)await this.read({fails:0,cut:false,maxCalls:400});
  this.check();
  for(const m of this.reminders)for(const from of this.openWindows(m)){
   // Where a second look was wrong and its check caught that, or it was not shown everything, it stays told until something new is said.
   if(this.misjudged.has(m.slug))continue;
   const truth=this.truth(m.slug,from);if(truth&&(truth.kind==='done'||truth.kind==='called_off'))throw Object.assign(Error('It stayed open although everything was read and the chats say it is done'),{more:{slug:m.slug,from,truth}});
   if(!truth){const claim=createReminderGate({root:this.root,store:this.store,now:new Date(this.now)}).claim({slug:m.slug,strip:{from}}).claim;if(claim!=='open')throw Object.assign(Error('Nothing was said about it and everything was read, yet it is not called open'),{more:{slug:m.slug,from,claim}});}
  }
  this.seen.closed+=this.closings().filter(x=>x.shown_by).length;
 }
 async walk(steps=6+this.r.int(10)){if(this.r.odds(0.03))this.chatter();for(let i=0;i<steps;i++){this.doing=i;await this.step();this.check();}await this.settleAll();}
 remove(){fs.rmSync(this.root,{recursive:true,force:true,maxRetries:3});}
}

export async function walkWorlds({from,count,until=()=>false}){
 const saw={walked:0,...Object.fromEntries(SEEN.map(key=>[key,0]))};
 for(let seed=from;seed<from+count&&!until();seed++){
  const world=new World(seed);let wrong=null;
  try{await world.walk();}catch(error){wrong={seed,step:world.doing,what:error.message,more:error.more,...(error.more?{}:{stack:String(error.stack).split('\n').slice(1,5)})};}
  if(wrong&&TRACE)console.error(JSON.stringify({rows:world.rows.map(r=>({...r,text:r.text.slice(0,120),answer:r.answer.slice(0,120)})),ledger:JSON.parse(fs.readFileSync(path.join(world.root,'.godspeed','reminder-record.json'),'utf8')),pages:world.store.list('deadlines').map(d=>({slug:d.native_slug,windows:d.windows,log:d.log})),closings:world.closings(),putBack:world.putBack},null,1));
  world.remove();
  saw.walked++;for(const key of Object.keys(world.seen))saw[key]+=world.seen[key];
  if(wrong)return {...saw,wrong};
 }
 return saw;
}
if(alone)console.log(JSON.stringify(await walkWorlds({from:Number(option('--from',1)),count:Number(option('--count',100))})));
