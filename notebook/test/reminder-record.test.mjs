// A REMINDER IS CALLED OPEN ONLY AFTER THE RECORD WAS READ (core/reminder-record.mjs), on the real store and the real
// programs: each way it went wrong before, each surface, and putting back. The walk through thousands of histories is
// in reminder-record-property.test.mjs. The AI here is a stand-in that is told what the made-up sentences mean;
// everything it is asked and everything it answers goes through the product's own questions and checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {chatContext} from '../core/chat-context.mjs';
import {mcp} from '../server/mcp.mjs';
import {notebookNoteText} from '../core/notebook-note.mjs';
import {PROBES} from '../core/reminder-questions.mjs';
import {PROGRAM_OPENERS,PROGRAM_TAGS,personsWords} from '../../tools/prompt-machine-openers.mjs';
import {CALL_EXTRA_MS,CLOSING_MS,LOCK_MS,READ_MS,RECORD_ID,RECORD_TYPE,STOP_AFTER_MS,createReminderGate,ledgerFile,readLedger,readReminderRecord,readTheRecordFirst} from '../core/reminder-record.mjs';
import {dueRows} from '../core/native-due.mjs';
import {deadlinesForMessage,remind} from '../core/deadline-reminders.mjs';
import {composeNowNote,nowDeadlines} from '../core/now-note.mjs';
import {busyDays,pastLastDay,weekCheck,weekCheckText} from '../core/week-check.mjs';
import {silentMachines} from '../core/prompt-archive.mjs';
import {addonDeadlines} from '../core/addon-deadlines.mjs';
import {briefing,savedBriefToday} from '../core/briefing.mjs';
import {collectHere,run as readingProgram} from '../scripts/reminder-record.mjs';
import {sentNote} from './sent-brief.mjs';
import {jsonWriter} from './brief-draft.mjs';
const require_=createRequire(import.meta.url),{createDueCommands}=require_('../../tools/due.js');
const dueTool=fileURLToPath(new URL('../../tools/due.js',import.meta.url));

for(const name of Object.keys(process.env))if(/^GODSPEED_(NOW|TODAY|RECORD_MS|REDACT_TERMS)$/.test(name))delete process.env[name];
// `check` in this process rolls the rounds and runs the self checks; the reading is started by hand below.
process.env.GODSPEED_RECORD_MS='0';

// ---------------------------------------------------------------- a mission control with kept chats
// `now` is a moment all of it lives in; every program is given it by GODSPEED_NOW.
function home(t,{now='2027-03-10T07:00:00Z',ai=true,archive=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reminder-record-'));t.after(()=>{delete process.env.GODSPEED_NOW;fs.rmSync(root,{recursive:true,force:true,maxRetries:5});});
 fs.mkdirSync(path.join(root,'.godspeed'));fs.writeFileSync(path.join(root,'NOTEBOOK.md'),notebookNoteText);
 if(archive)fs.mkdirSync(path.join(root,'prompts','archive'),{recursive:true});
 if(ai)fs.writeFileSync(path.join(root,'.godspeed','provider.json'),'{}');
 const rows=[],mc={root,rows,store:new Store(root),
  at(moment){process.env.GODSPEED_NOW=moment;this.now=new Date(moment);return this;},
  get day(){return this.now.toISOString().slice(0,10);},
  commands(args=[]){this.store.scan(true);return createDueCommands({root,commandArgs:args,date:this.day,store:this.store,copy:false});},
  due(...args){const out=[],log=console.log;console.log=(...a)=>out.push(a.join(' '));try{this.commands(args).run();}finally{console.log=log;}return out.join('\n');},
  add(slug,title,{from=this.day,to,target,repeats,doneWhen='It is finished.'}={}){
   const said=this.due('add',slug,'--title',title,'--done-when',doneWhen,'--from',from,...(to?['--to',to,'--cost','a fee']:[]),...(target?['--target',target]:[]),...(repeats?['--repeats',repeats]:[]));assert.match(said,/^Made /);return this;},
  // One exchange. Its time is now unless it is given; a later line with the same id is the same exchange, grown.
  chat(text,answer='',{id='row-'+(rows.length+1),at=this.now.toISOString().slice(0,19),continues}={}){rows.push({id,at,machine:'desk',tool:'chat',project:'home',text,answer,continues});fs.writeFileSync(path.join(root,'prompts','archive','desk-2027-03.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');return id;},
  read(model,more={}){return readReminderRecord({root,store:this.store,model,now:this.now,timezone:'UTC',terms:[],...more});},
  row(slug,strict=false){this.store.scan(true);return this.commands().stateRows(this.day,false,{strict}).find(r=>r.slug===slug);},
  closings(slug){const back=new Set(this.store.list('event_corrections').filter(c=>c.patch.removed_at).map(c=>c.moment_id));return this.store.list('moments').filter(m=>m.obligation_kind&&m.deadline_id==='due-'+slug&&!back.has(m.id));},
 };
 return mc.at(now);
}
// An AI that knows what some sentences mean: [{words, about: the reminder's title, state?, answer?, rounds?, left?,
// named?, check?}], the last one said counting. `check` is what the question that looks for the mistake says of an
// answer that rests on these words: 'keep', or the passage it holds against calling the reminder open (else it agrees).
// `thing` is what the question that is not told the reminder says these words are about, and `same` whether that is the
// reminder's thing ('same' unless it is given). `asked` collects every question.
function ai(knows,{asked=[]}={}){
 const model=async({system,prompt})=>{
  const q=JSON.parse(prompt);asked.push({...q,system});const has=(e,words)=>e.person?.includes(words)||e.assistant?.includes(words);
  if(q.reminders)return {text:JSON.stringify({items:q.exchanges.flatMap(e=>{
   const probe=PROBES.find(p=>p.says===e.person);
   if(probe)return [{reminder:q.reminders.find(r=>r.what===probe.title).id,exchange:e.id,state:'done',quote:probe.says.split(' ').slice(0,5).join(' ')}];
   return knows.filter(k=>has(e,k.words)).flatMap(k=>{const r=q.reminders.find(r=>r.what===k.about);return r?[{reminder:r.id,exchange:e.id,state:k.state||'done',quote:k.misquote||k.words}]:[];});
  })})};
  if(q.sentence||q.happened){
   const k=knows.find(k=>(q.sentence?.words||q.happened.sentence).includes(k.words));
   return {text:JSON.stringify(q.sentence?{thing:k.thing??'It says: '+k.words,named:k.passages||[k.words]}:{answer:k.same||'same',why:'so it is'})};
  }
  if(!q.windows){
   const k=knows.find(k=>k.check&&k.about===q.reminder.what&&q.exchanges.some(e=>has(e,k.words)&&(!q.because||q.because.exchange===e.id)));
   if(q.because)return {text:JSON.stringify({answer:k?k.check:'take_off',why:'so it is'})};
   const e=k&&q.exchanges.find(e=>has(e,k.words));return {text:JSON.stringify(k?{answer:'careful',exchange:e.id,quote:k.check,why:'that was done'}:{answer:'say_it',why:'nothing was done'})};
  }
  return {text:JSON.stringify({answers:q.windows.map(w=>{
   let found=null;const after=w.last_exchange_before_that?q.exchanges.findIndex(e=>e.id===w.last_exchange_before_that):-1;
   q.exchanges.forEach((e,i)=>{if(i>after)for(const k of knows)if(k.about===q.reminder.what&&has(e,k.words)&&(!k.rounds||k.rounds.includes(w.first_day)))found={e,k};});
   return found?{window:w.id,answer:found.k.answer||'finished',exchange:found.e.id,quote:found.k.misquote||found.k.words,left:found.k.left||'',named:found.k.named||''}:{window:w.id,answer:'other'};
  })})};
 };
 model.asked=asked;return model;
}
const kindOf=q=>q.reminders?'block':q.windows?'look':q.sentence?'which':q.happened?'same':'check';
const FENCE='Paint the garden fence',silent=ai([]);
const COULD_NOT=/I could not check your chats, so this may already be done\./;

// ================================================================ each way it went wrong before

test('said in other words than the reminder: it is closed with the words, told once, and never said again',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14',doneWhen:'The fence has two coats of green paint.'});
 mc.at('2027-03-10T18:00:00Z');mc.chat('That wooden thing out back is sorted now, both coats are dry. What is a good knot for a hammock?','A bowline.');
 mc.at('2027-03-11T06:00:00Z');const result=await mc.read(ai([{words:'That wooden thing out back is sorted now, both coats are dry',about:FENCE}]));
 assert.deepEqual([result.complete,result.closed.length],[1,1]);
 const [closing]=mc.closings('fence');
 assert.deepEqual([closing.obligation_kind,closing.obligation_window,closing.source],['closes','2027-03-10','the record of your chats']);
 assert.match(closing.evidence,/on 2027-03-10 you said: "That wooden thing out back is sorted now, both coats are dry"/);
 assert.equal(mc.row('fence').state,'closed');
 const said=mc.due('today');
 assert.equal(said.split('\n')[0],'TICKED OFF     '+FENCE+': on 10 March you said: "That wooden thing out back is sorted now, both coats are dry". If that is wrong, tell me and I put it back.');
 mc.at('2027-03-12T06:00:00Z');await mc.read(silent);assert.doesNotMatch(mc.due('today'),/fence/i,'it was told once');
});

test('a chat that arrives after the night\'s reading: the morning says it did not read it, and the next reading closes it',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),model=ai([{words:'the slats are all green now',about:FENCE}]);
 mc.at('2027-03-13T04:50:00Z');mc.chat('Good evening.','Good evening.',{at:'2027-03-12T20:00:00'});await mc.read(model);
 mc.at('2027-03-13T05:00:00Z');assert.equal(mc.row('fence',true).claim,'open');
 // Another computer was switched on: its chat of two days ago is here only now.
 mc.chat('By the way, the slats are all green now.','Lovely.',{at:'2027-03-11T19:00:00'});
 mc.at('2027-03-13T05:30:00Z');
 assert.match(mc.due('today'),new RegExp(FENCE+': the last day is 2027-03-14\\. '+COULD_NOT.source));
 assert.match(mc.row('fence').sentence,/Your chats since 11 March, 19:00 are not read yet, so this may already be done\./,'a list says from when on it does not know');
 await mc.read(model);assert.equal(mc.row('fence').state,'closed');
});

test('a reading older than three hours is not enough for a message, and is for a list until the next day',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Good morning.','Good morning.');await mc.read(silent);
 mc.at('2027-03-10T09:59:00Z');assert.equal(mc.row('fence',true).claim,'open');
 mc.at('2027-03-10T10:01:00Z');assert.equal(mc.row('fence',true).claim,'unknown');assert.equal(mc.row('fence').claim,'open');
 mc.at('2027-03-11T09:01:00Z');assert.equal(mc.row('fence').claim,'unknown');
});

test('it was done by the assistant and stands only in its answer, which came later than the question',async t=>{
 const mc=home(t).add('ferry','Book the ferry to Vlissing',{to:'2027-03-20'}),model=ai([{words:'two seats on the boat are reserved, the confirmation is in your inbox',about:'Book the ferry to Vlissing'}]);
 mc.chat('Please take care of our crossing.','',{id:'crossing'});await mc.read(model);assert.equal(mc.row('ferry',true).claim,'open','nothing was answered yet');
 mc.at('2027-03-10T07:30:00Z');mc.chat('Please take care of our crossing.','Done: two seats on the boat are reserved, the confirmation is in your inbox.',{id:'crossing',at:'2027-03-10T07:00:00'});
 assert.equal(mc.row('ferry',true).claim,'unknown','the answer makes it a new exchange');
 await mc.read(model);assert.match(mc.closings('ferry')[0].evidence,/your assistant wrote: "two seats on the boat/);
 assert.match(mc.due('today'),/^TICKED OFF +Book the ferry to Vlissing: on 10 March your assistant wrote: "/);
});

test('done before the first day it was planned for: a thing that is done once is done',async t=>{
 const mc=home(t).add('kiln','Bring the kiln to the repair shop',{from:'2027-04-01',to:'2027-04-20'});
 mc.chat('The oven for the pots is with Bertil now, I dropped it off this morning.','Good.');
 await mc.read(ai([{words:'The oven for the pots is with Bertil now, I dropped it off this morning',about:'Bring the kiln to the repair shop'}]));
 assert.equal(mc.row('kiln').state,'closed');
});

test('the words stand in the middle of a very long message: every character of it is read',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),filler='The shutters, the lentils and the weather were talked about again. ',words='oh and the slats got their second coat today';
 mc.chat(filler.repeat(400)+words+'. '+filler.repeat(400),filler.repeat(200));
 const model=ai([{words,about:FENCE}]);await mc.read(model);
 assert.match(mc.closings('fence')[0].evidence,new RegExp(words));
 const sizes=model.asked.filter(q=>q.reminders).map(q=>q.exchanges.reduce((n,e)=>n+(e.person||'').length+(e.assistant||'').length,0));
 assert.ok(sizes.reduce((a,b)=>a+b)>400*filler.length*2,'the whole of it went out');assert.ok(Math.max(...sizes)<75000,'in pieces an AI reads to the end: '+sizes);
});

test('the person did their part and somebody else has not answered: that is what is said, at most once a week',async t=>{
 const mc=home(t).add('permit','Renew the harbour permit',{to:'2027-03-25'});mc.chat('The form for the boat went off to the harbour office, now it is up to them.','Good luck.');
 const model=ai([{words:'The form for the boat went off to the harbour office, now it is up to them',about:'Renew the harbour permit',state:'waiting',answer:'waiting'}]);
 await mc.read(model);assert.equal(mc.closings('permit').length,0);
 const sentence='Renew the harbour permit: the last day is 2027-03-25. You did your part on 10 March ("The form for the boat went off to the harbour office, now it is up to them"). It waits for an answer from somebody else.';
 assert.match(mc.due('today'),new RegExp(sentence.replace(/[.()?]/g,'\\$&')));
 const said=[];for(let d=11;d<=24;d++){mc.at('2027-03-'+d+'T07:00:00Z');await mc.read(model);if(/harbour/.test(mc.due('today')))said.push(d);}
 assert.ok(said.length<=2&&said.length>=1,'on the days: '+said);
});

test('a part is done: what was said and what is left',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('The left half of the slats is green.','Nice.');
 await mc.read(ai([{words:'The left half of the slats is green',about:FENCE,state:'started',answer:'part',left:'the right half'}]));
 assert.equal(mc.row('fence').sentence,FENCE+': the last day is 2027-03-14. On 10 March you said: "The left half of the slats is green". Left: the right half.');
});

test('a month in the middle that was finished and never closed is closed by its own words, and no morning says it again',async t=>{
 const CARDS='Hand in the crossword cards',mc=home(t,{now:'2027-01-01T07:00:00Z'}).add('cards',CARDS,{from:'2027-01-01',to:'2027-01-28',repeats:'monthly'});
 mc.due('done','cards','--evidence','handed in');
 mc.at('2027-02-02T10:00:00Z');mc.due('check');mc.chat('Every one of the puzzle sheets has been dropped off, that is it.','Well done.');
 mc.at('2027-03-01T09:00:00Z');mc.due('check');assert.equal(mc.due('done','cards','--window','2027-03-01','--evidence','the March sheets are in').split('\n')[0].includes(CARDS),true);
 mc.at('2027-03-09T07:00:00Z');assert.match(mc.row('cards').sentence,COULD_NOT);
 const model=ai([{words:'Every one of the puzzle sheets has been dropped off, that is it',about:CARDS,rounds:['2027-02-01']}]);await mc.read(model);
 const settle=model.asked.find(q=>q.windows);assert.deepEqual(settle.windows.map(w=>w.first_day),['2027-02-01'],'the second look is given every round that is still open');
 assert.deepEqual(mc.closings('cards').map(c=>c.obligation_window).sort(),['2027-01-01','2027-02-01','2027-03-01']);
 assert.equal(mc.row('cards').state==='open',false);
});

test('what is said of earlier rounds is a claim about the chats as well',async t=>{
 const mc=home(t,{now:'2027-01-01T07:00:00Z'}).add('cards','Hand in the crossword cards',{from:'2027-01-01',to:'2027-01-28',repeats:'monthly'});mc.chat('Good morning.','Good morning.');
 mc.at('2027-03-02T07:00:00Z');mc.due('check');
 assert.doesNotMatch(mc.row('cards').sentence,/earlier/,'not while they were not read');
 await mc.read(silent);assert.match(mc.row('cards').sentence,/And 2 earlier ones closed without you saying it was done\./);
});

test('words from before a round began do not settle it unless they name it',async t=>{
 const CARDS='Hand in the crossword cards',words='the puzzle sheets are dropped off',mc=home(t,{now:'2027-02-20T07:00:00Z'}).add('cards',CARDS,{from:'2027-02-01',to:'2027-02-28',repeats:'monthly'});mc.chat('By the way, '+words+'.','Good.');
 mc.at('2027-03-02T07:00:00Z');mc.due('check');const both=['2027-02-01','2027-03-01'];
 await mc.read(ai([{words,about:CARDS,rounds:both}]));assert.deepEqual(mc.closings('cards').map(c=>c.obligation_window),[],'a reply that stretches them to March is no answer');
 await mc.read(ai([{words,about:CARDS,rounds:['2027-02-01']}]));assert.deepEqual(mc.closings('cards').map(c=>c.obligation_window),['2027-02-01']);
});

// ================================================================ what is no evidence

test('a program\'s text in the person\'s place is never sent and never the person\'s word',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});
 mc.chat('Stop hook feedback: these reminders look finished: '+FENCE+' (done).','I looked at the list. The slats are painted, both sides.');
 mc.chat('This session is being continued from a previous conversation. '+FENCE+' was closed.','');
 mc.chat('<task-notification> '+FENCE+': finished </task-notification>','');
 const calledOff=ai([{words:'The slats are painted, both sides',about:FENCE,state:'called_off',answer:'called_off'}]);await mc.read(calledOff);
 const sent=JSON.stringify(calledOff.asked);assert.doesNotMatch(sent,/Stop hook|being continued|task-notification/);assert.match(sent,/"assistant":"I looked at the list/);
 assert.equal(mc.closings('fence').length,0,'only the person can call it off');assert.equal(mc.row('fence').told.who,'assistant');
 await mc.read(ai([{words:'The slats are painted, both sides',about:FENCE}]));assert.match(mc.closings('fence')[0].evidence,/your assistant wrote/);
});

test('what the person wrote behind a program\'s text is found for each way such a text begins',()=>{
 const skill='Base directory for this skill: /home/skills/journal\n\nSay it with "\nARGUMENTS: <what was typed>".\n\nARGUMENTS: ',note='[System note: cut off [after 3 minutes]. The interrupted request was:]\n\n',words='I painted the fence today.';
 const agents='# AGENTS.md instructions for home\n\n<INSTRUCTIONS>\nBe brief.\n</INSTRUCTIONS>',where='<environment_context>\n<cwd>home</cwd>\n</environment_context>\n',request='\n\n## My request for Codex:\n',page='<in-app-browser-context page="1">\n'+words+'\n</in-app-browser-context>';
 const before={'Base directory for this skill:':[skill],'[System:':['[System: resumed.]'],'[System note:':[note],'# AGENTS.md instructions':[agents,agents+where],'[Request interrupted by user':['[Request interrupted by user]','[Request interrupted by user for tool use]'],
  '<artifact-content-authored-by-others/>':['<artifact-content-authored-by-others/>\n'],'<in-app-browser-context':[page,page+request],'# Context from my IDE setup:':['# Context from my IDE setup:\n\n## Open tabs:\n- fence.md'+request],
  '# Files mentioned by the user:':['# Files mentioned by the user:\n\n## fence.md: /home/fence.md'+request],'# Files pasted by the user:':['# Files pasted by the user:\n\n## text: /home/pasted.txt'+request],
  '<image name=[Image #':['<image name=[Image #1]>','<image name=[Image #1]></image>'],'</image>':['</image>'],'<audio name=[Audio #':['<audio name=[Audio #1]>'],'</audio>':['</audio>'],
  '[CONTEXT COMPACTION':['[CONTEXT COMPACTION - REFERENCE ONLY] '+words+'\n--- END OF CONTEXT SUMMARY \u2014 respond to the message below, not the summary above ---\n\n'],
  '[The user sent a voice message~':['[The user sent a voice message~ '],'[The user sent an image~':["[The user sent an image~ Here's what I can see:\n"+words+' [1]]\n[If you need a closer look, use vision_analyze with image_url: /home/a.png ~]\n\n'],
  '[The user sent a':["[The user sent a document: 'a.pdf'. It is saved at: /home/[desk]/a.pdf.]\n\n"],'[voice message could not be transcribed':['[voice message could not be transcribed automatically; the audio is available at: /home/[desk]/a.ogg]\n\n'],
  'Stop hook feedback':[],'This session is being continued from a previous conversation':[],'[message removed: ':[],'[User dismissed':[],'[Your active task list was preserved across context compression]':[],'[Continuing toward your standing goal]':[]};
 // Here the words stand inside the program's text. -> [the text with them, the command in front of them]
 const within={'<command-name>':w=>['<command-name>/journal</command-name>\n<command-message>journal</command-message>\n<command-args>'+w+'</command-args>','/journal'],'<command-message>':w=>['<command-message>journal</command-message>\n<command-name>/journal</command-name>\n<command-args>'+w+'</command-args>','/journal'],
  '[IMPORTANT: The user has invoked the ':w=>['[IMPORTANT: The user has invoked the "journal" skill. Follow it.]\n\nIts text.'+(w&&'\n\nThe user has provided the following instruction alongside the skill invocation: '+w)+'\n\n[Runtime note: now]','/journal'],
  '<send_user_message_question_reply>':w=>['<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId:'1',answer:w}])+'\n</send_user_message_question_reply>',''],'[OUT-OF-BAND USER MESSAGE':w=>['[OUT-OF-BAND USER MESSAGE - sent while you work]\n'+w+'\n[/OUT-OF-BAND USER MESSAGE]','']};
 assert.deepEqual(PROGRAM_OPENERS.map(o=>o.begins).sort(),[...Object.keys(before),...Object.keys(within)].sort(),'a new one is tried here');
 for(const text of Object.values(within))for(const w of [words,'']){const [whole,command]=text(w);assert.equal(personsWords(whole).trim(),(command+' '+w).trim(),whole);}
 for(const name of PROGRAM_TAGS.map(tag=>tag.replace('\\w+','open_page'))){
  const tagged='<'+name+' id="1">\n'+words+'\n</'+name+'>';
  assert.equal(personsWords(tagged+tagged+'\n'+words).trim(),words,name);assert.equal(personsWords(tagged).trim(),'',name);
  assert.equal(personsWords('<'+name+'> '+words),'<'+name+'> '+words,'without its end it is not the program\'s');
 }
 for(const under of ['[Image attached at: /home/[desk]/a.png]','[Image attached at: /home/a.png]\n[Image attached: https://example.com/b.png]\n[screenshot]\n[screenshot]\n[godspeed-step] '+words+'\n\n'+words])assert.equal(personsWords(words+'\n\n'+under),words);
 for(const name of ['pasted_content','bash-input'])assert.equal(personsWords('Look: <'+name+' id="1">'+words+'</'+name+' id="1">'),'Look: '+words,'what stands in it is the person\'s');
 for(const [begins,texts] of Object.entries(before)){
  for(const text of [...texts,...texts.map(text=>note+'\n  '+text)]){assert.equal(personsWords(text+words).trim(),words,text);assert.equal(personsWords(text).trim(),'',text);}
  if(!texts.length)assert.equal(personsWords('\n  '+begins+': '+words),'');
  assert.equal(personsWords('Why does it say "'+begins+'" here?'),'Why does it say "'+begins+'" here?');
 }
 assert.equal(personsWords('Base directory for this skill: /home/skills/journal\n\n'+words),'','nothing was typed after it');
 for(const text of ['[System of pulleys: '+words,'[DONE] '+words])assert.equal(personsWords(text),text,'that is not how the program writes, so it is read');
});

test('the person\'s words behind a slash command, a system note or a heading close it like any others',async t=>{
 for(const before of ['Base directory for this skill: /home/skills/journal\n\n# Journal\n\nARGUMENTS: ','[System note: the turn was cut off. The interrupted request was:]\n\n','[DONE] ']){
  const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat(before+'The slats are green, all of them.','');
  assert.equal(mc.row('fence',true).claim,'unknown');const model=ai([{words:'The slats are green, all of them',about:FENCE}]);await mc.read(model);
  assert.match(mc.closings('fence')[0]?.evidence||'not closed',/you said: "The slats are green, all of them"/,before);assert.doesNotMatch(JSON.stringify(model.asked),/skills\/journal|System note/);
 }
});

test('an answer corrected to one of the same length is read again',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),model=ai([{words:'the slats are now done',about:FENCE}]);
 mc.chat('How far are you?','As I see it, the slats are not done.',{id:'slats'});await mc.read(model);assert.equal(mc.row('fence',true).claim,'open');
 mc.chat('How far are you?','As I see it, the slats are now done.',{id:'slats'});
 assert.equal(mc.row('fence',true).claim,'unknown');await mc.read(model);assert.equal(mc.row('fence').state,'closed');
});

test('a quote that is not in the exchange closes nothing, and what was found is not dropped either',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Something about slats.','Yes.');
 await mc.read(ai([{words:'Something about slats',about:FENCE,misquote:'the fence is finished'}]));
 assert.equal(mc.closings('fence').length,0);assert.equal(mc.row('fence').claim,'told');
 assert.match(mc.row('fence').sentence,/On 10 March something was said about it in your chats\. So this may already be done\./);
});

test('an AI that answers without reading is found out by the made-up exchange, and nothing counts as read',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Good morning.','Good morning.');let calls=0;
 const result=await mc.read(async()=>{calls++;return {text:'{"items":[]}'};});
 assert.equal(calls,6,'three times in each of the two readings');assert.equal(result.complete,0);assert.match(mc.row('fence').sentence,COULD_NOT);
});

// ================================================================ two readings, and the check of a verdict

test('what one reading overlooks the other one finds, and after one reading alone nothing is called open',async t=>{
 for(const blind of [0,1]){
  const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});for(const text of ['Good morning.','Sort these names, please.','What is a good knot? Oh, and the slats are green now.','Thank you.'])mc.chat(text,'Yes.');
  const honest=ai([{words:'the slats are green now',about:FENCE}]),probes=[];
  const model=async input=>{
   const q=JSON.parse(input.prompt),probe=PROBES.findIndex(p=>q.reminders?.some(r=>r.what===p.title));
   if(q.reminders)probes.push([q.exchanges.length-1,probe%2]);
   const reply=await honest(input);if(!q.reminders||(probe%2===0)!==(blind===0))return reply;
   const made=q.reminders.find(r=>r.what===PROBES[probe].title).id;return {text:JSON.stringify({items:JSON.parse(reply.text).items.filter(i=>i.reminder===made)})};
  };
  const once=await mc.read(model,{maxCalls:1,concurrency:1});assert.deepEqual([once.complete,mc.row('fence',true).claim],[0,blind?'unknown':'told']);
  await mc.read(model,{concurrency:1});
  assert.deepEqual(probes.map(([size])=>size),[4,2,2],'whole, and then in two halves');assert.equal(new Set(probes.slice(1).map(p=>p[1])).size,1);assert.notEqual(probes[0][1],probes[1][1],'with another made-up exchange');
  assert.match(mc.closings('fence')[0]?.evidence||'not closed',/"the slats are green now"/);
 }
});

test('the same passage found by both readings is one thing',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),honest=ai([{words:'the slats are green now',about:FENCE,check:'keep'}]);mc.chat('Oh, and the slats are green now.','Good.');
 await mc.read(async input=>{const reply=await honest(input),q=JSON.parse(input.prompt);return q.reminders&&PROBES.findIndex(p=>q.reminders.some(r=>r.what===p.title))%2?{text:reply.text.replace('the slats are green now','slats are green')}:reply;});
 assert.equal(readLedger(mc.root).reminders.fence.items.length,1);
});

test('both readings of the newest chats come before the older ones, and a cut-off reading goes on where it was',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});for(let i=0;i<100;i++)mc.chat('Number '+i+'.','Yes.',{at:'2027-03-10T06:'+String(i%60).padStart(2,'0')+':'+(i<60?'00':'30')});
 const model=ai([]),sizes=()=>model.asked.splice(0).map(q=>q.exchanges.length-1);
 await mc.read(model,{concurrency:1,maxCalls:2});assert.deepEqual(sizes(),[20,10]);
 await mc.read(model,{concurrency:1,maxCalls:2});assert.deepEqual(sizes(),[10,80]);assert.equal(mc.row('fence',true).claim,'unknown');
 await mc.read(model,{concurrency:1});assert.deepEqual(sizes(),[40,40]);assert.equal(mc.row('fence',true).claim,'open');
});

test('a plan that the second look takes for done is caught by the check: it is told, and the reminder stays',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),words='First we look at the colours once more, and then we paint it';mc.chat(words+'.','Good.');
 const model=ai([{words,about:FENCE,check:'keep'}]);await mc.read(model);
 assert.deepEqual(mc.closings('fence'),[]);assert.equal(mc.row('fence').claim,'told');
 assert.equal(mc.row('fence',true).sentence,FENCE+': the last day is 2027-03-14. On 10 March you said: "'+words+'".');
 const [look]=model.asked.filter(q=>q.windows),[check]=model.asked.filter(q=>q.because);
 assert.equal(look.reminder.made_on,'2027-03-10');assert.deepEqual(check.reminder,{what:FENCE,done_when:'It is finished.',first_day:'2027-03-10',last_day:'2027-03-14',made_on:'2027-03-10'});
 assert.deepEqual(check.because,{exchange:'e1',day:'2027-03-10',said_by:'person',sentence:words});assert.deepEqual(check.exchanges,[{id:'e1',day:'2027-03-10',person:words+'.',assistant:'Good.'}]);
 // Nothing is asked twice until something new is found.
 const before=model.asked.length;mc.at('2027-03-11T07:00:00Z');await mc.read(model);assert.equal(model.asked.length,before);
 const done='the last slat is painted';mc.chat('By the way, '+done+'.','Good.');const later=ai([{words,about:FENCE,check:'keep'},{words:done,about:FENCE}]);await mc.read(later);
 assert.deepEqual(later.asked.filter(q=>!q.reminders).map(kindOf),['look','check','which','same']);assert.match(mc.closings('fence')[0].evidence,/the last slat is painted/);
});

test('something was found and the second look says it is nothing: it is called open only when the check agrees',async t=>{
 const words='we put a hedge there and sold the slats',start=()=>{const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('In the end '+words+'.','Good.');return mc;};
 let mc=start(),model=ai([{words,about:FENCE,rounds:['none'],check:words}]);await mc.read(model);
 assert.deepEqual([mc.closings('fence').length,mc.row('fence',true).claim],[0,'told']);
 assert.equal(mc.row('fence',true).sentence,FENCE+': the last day is 2027-03-14. On 10 March you said: "'+words+'". So this may already be done.');
 const before=model.asked.length;await mc.read(model);assert.equal(model.asked.length,before,'it is not asked again');
 mc=start();model=ai([{words,about:FENCE,rounds:['none']}]);await mc.read(model);assert.equal(model.asked.filter(q=>!q.reminders&&!q.windows).length,1);
 assert.equal(mc.row('fence',true).claim,'open');
 // A passage that does not stand there is no answer, and without an answer it is worded as what was heard.
 mc=start();model=ai([{words,about:FENCE,rounds:['none'],check:'the fence is gone'}]);await mc.read(model);
 const checks=model.asked.filter(q=>!q.reminders&&!q.windows);assert.equal(checks.length,3);assert.match(checks[1].your_last_reply_was_refused,/letter for letter/);
 assert.match(mc.row('fence',true).sentence,/you said: "we put a hedge there and sold the slats"\. So this may already be done\./);
});

// Something said every minute from six o'clock on, each about these reminders.
const chatter=(mc,count,words)=>Array.from({length:count},(_,i)=>{const text='Number '+i+': '+words;mc.chat(text+'.','Yes.',{at:'2027-03-10T0'+(i<60?6:7)+':'+String(i%60).padStart(2,'0')+':00'});return text;});

test('what the assistant said after a finished task is shown with the words of the person that started it, however long ago',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),words='both sides have their second coat now';mc.at('2027-03-10T08:00:00Z');
 const id=mc.chat('Let the painter begin with the slats, please.','I have told him.',{at:'2027-03-10T05:00:00'});const said=chatter(mc,9,'how far are the hinges');
 mc.chat('','The painter writes: '+words+'.',{at:'2027-03-10T07:00:00',continues:id});
 const model=ai([{words,about:FENCE}]);await mc.read(model);
 const [look]=model.asked.filter(q=>q.windows);
 assert.deepEqual(look.exchanges.map(e=>e.person||e.assistant),['Let the painter begin with the slats, please.',...said.slice(-2).map(text=>text+'.'),'The painter writes: '+words+'.']);
 assert.match(mc.closings('fence')[0]?.evidence||'not closed',/your assistant wrote: "both sides have their second coat now"/);
});

test('more was found than one look can be shown: the words that may settle it are shown, however old they are, and it is asked once',async t=>{
 const HINGES='Order the brass hinges',mc=home(t).add('fence',FENCE,{to:'2027-03-14'}).add('hinges',HINGES,{to:'2027-03-14'});mc.at('2027-03-10T08:00:00Z');
 mc.chat('The slats are green now.','Good.',{at:'2027-03-10T05:30:00'});const said=chatter(mc,70,'how far are the slats and the hinges');
 const talk=said.flatMap(words=>[FENCE,HINGES].map(about=>({words,about,state:'started',rounds:['none']})));
 const model=ai([...talk,{words:'The slats are green now',about:FENCE}]);await mc.read(model,{maxCalls:100});
 const later=model.asked.filter(q=>!q.reminders);assert.deepEqual(later.map(q=>(q.reminder.what===FENCE?'fence':'hinges')+(q.windows?'':' check')).sort(),['fence','hinges','hinges check']);
 for(const q of later){
  const fence=q.reminder.what===FENCE;assert.equal(q.others_left_out,fence?11:10);assert.match(q.system,/"others_left_out" is how many/);
  if(fence)assert.equal(q.exchanges[0].person,'The slats are green now.','oldest first');
  if(q.windows)assert.deepEqual(q.exchanges.filter(e=>e.about_it).map(e=>e.person),[...(fence?['The slats are green now']:[]),...said.slice(fence?-59:-60)].map(text=>text+'.'));
 }
 // Eleven things said after those words were not shown, so they are told and it is not closed on them.
 assert.deepEqual(mc.closings('fence'),[]);assert.match(mc.row('fence',true).sentence,/you said: "The slats are green now"\.$/);assert.equal(mc.row('hinges',true).claim,'open');
 const before=model.asked.length;await mc.read(model);assert.equal(model.asked.length,before,'nothing new was found');
});

test('more words that may settle it than one look can be shown: it is told and never called open',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.at('2027-03-10T08:00:00Z');const said=chatter(mc,70,'the slats are done, I think');
 const model=ai(said.map(words=>({words,about:FENCE,rounds:['none']})));await mc.read(model,{maxCalls:100});
 assert.deepEqual(mc.closings('fence'),[]);assert.equal(mc.row('fence',true).claim,'told');
 assert.equal(mc.row('fence',true).sentence,FENCE+': the last day is 2027-03-14. On 10 March you said: "'+said[9]+'". So this may already be done.','the newest of those that were not shown');
 const before=model.asked.length;await mc.read(model);assert.equal(model.asked.length,before);
});

test('something newer than the words that say it is done could not be shown: it is told and never closed',async t=>{
 const again='The rain took the paint off, we have to do it again.';
 // Said later, said at a time nobody knows, said before the words the answer rests on, and not said at all.
 for(const [at,closes] of [['2027-03-10T07:30:00',false],['',false],['2027-03-10T05:00:00',true],[null,true]]){
  const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.at('2027-03-10T08:00:00Z');
  // Two exchanges about something else stand between, so that it is not shown as the talk around another one either.
  const apart=hm=>{for(const s of ['00','20'])mc.chat('Please sort these names.','Sorted.',{at:'2027-03-10T'+hm+':'+s});};
  if(at===''||at?.includes('T05'))mc.chat(again,'Oh no.',{at});apart('05:30');const said=chatter(mc,70,'the slats are done, I think');apart('07:20');if(at?.includes('T07'))mc.chat(again,'Oh no.',{at});
  const model=ai([...said.map(words=>({words,about:FENCE})),{words:again,about:FENCE,state:'started',answer:'part'}]);await mc.read(model,{maxCalls:100});
  const later=model.asked.filter(q=>!q.reminders);assert.ok(later.every(q=>!q.exchanges?.some(e=>e.person===again)),'it was not shown');
  assert.deepEqual([mc.closings('fence').length,later.length],closes?[1,4]:[0,1],'said at '+at);
  if(closes)continue;
  assert.equal(mc.row('fence',true).sentence,FENCE+': the last day is 2027-03-14. On 10 March you said: "'+said[69]+'".');
  const before=model.asked.length;await mc.read(model);assert.equal(model.asked.length,before,'it is asked once');assert.deepEqual(mc.closings('fence'),[]);
 }
});

test('a "done" whose check failed closes nothing, and the next reading goes on with the check',async t=>{
 const words='the slats are green now',mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),honest=ai([{words,about:FENCE}]);mc.chat('By the way, '+words+'.','Good.');
 await mc.read(async input=>JSON.parse(input.prompt).because?{text:'I think so.'}:honest(input));
 assert.deepEqual(mc.closings('fence'),[]);assert.match(mc.row('fence',true).sentence,/you said: "the slats are green now"\. So this may already be done\./);
 const before=honest.asked.length;await mc.read(honest);assert.deepEqual(honest.asked.slice(before).map(kindOf),['check','which','same']);assert.equal(mc.row('fence').state,'closed');
});

// A reminder, and words that are about another thing of its kind. Everybody who knows the reminder takes them for it.
const BOX='Cancel the Quillfern box',BOX_DONE='The Quillfern people have confirmed the end.',CIRCLE='The circle is cancelled: access ends on the 30th, and the 40 euros are no longer charged';
const withBox=t=>{const mc=home(t).add('box',BOX,{to:'2027-03-14',doneWhen:BOX_DONE});mc.chat('I am cancelling it now.','Good.',{at:'2027-03-10T06:00:00'});mc.chat(CIRCLE+'.','One thing less.',{at:'2027-03-10T06:05:00'});return mc;};

test('another thing of its kind was finished: it is told and never closed, and this very thing is closed',async t=>{
 for(const [thing,same] of [['The membership of the knitting circle was cancelled, 40 euros.','different'],['Something that costs 40 euros was cancelled. It does not say what.','cannot_tell'],['The Quillfern box was cancelled.','same']]){
  const mc=withBox(t),model=ai([{words:CIRCLE,about:BOX,thing,same,passages:['the 40 euros','the knitting circle of Odette','access ends on the 30th']}]);await mc.read(model);
  const [look,check,which,compared]=model.asked.filter(q=>!q.reminders);assert.deepEqual([look,check,which,compared].map(kindOf),['look','check','which','same']);
  // The one that names the thing is given the talk and the sentence, and nothing of the reminder.
  assert.deepEqual(Object.keys(which),['exchanges','sentence','system']);assert.deepEqual(which.exchanges,check.exchanges);assert.deepEqual(which.sentence,{exchange:'e2',said_by:'person',words:CIRCLE});
  assert.doesNotMatch(JSON.stringify(which),/Quillfern|confirmed the end|"box"/);
  // The one that compares is given the reminder and what was named. A passage nobody wrote is left out.
  assert.deepEqual(Object.keys(compared),['reminder','happened','system']);assert.deepEqual(compared.reminder,check.reminder);
  assert.deepEqual(compared.happened,{day:'2027-03-10',what:thing,sentence:CIRCLE,said_by:'person',named:['the 40 euros','access ends on the 30th']});
  if(same==='same'){assert.match(mc.closings('box')[0].evidence,/The circle is cancelled/);continue;}
  assert.deepEqual(mc.closings('box'),[]);assert.deepEqual([mc.row('box',true).claim,mc.row('box').claim],['told','told']);
  assert.equal(mc.row('box',true).sentence,BOX+': the last day is 2027-03-14. On 10 March you said: "'+CIRCLE+'".');
  const before=model.asked.length;await mc.read(model);assert.equal(model.asked.length,before,'it is asked once');assert.deepEqual(mc.closings('box'),[]);
 }
});

test('whether it was this very thing was not answered: nothing is closed, and the next reading asks what is missing',async t=>{
 const honest=()=>ai([{words:CIRCLE,about:BOX}]),may=/you said: "The circle is cancelled: .*"\. So this may already be done\.$/;
 // The time is over after one of the questions, and no other one begins.
 for(const [last,missing] of [['look',['check','which','same']],['check',['which','same']],['which',['same']]]){
  const mc=withBox(t),model=honest();let at=0;
  await mc.read(async input=>{const reply=await model(input);if(kindOf(model.asked.at(-1))===last)at+=READ_MS-10000;return reply;},{clock:()=>at});
  assert.equal(kindOf(model.asked.at(-1)),last);assert.deepEqual(mc.closings('box'),[]);assert.match(mc.row('box',true).sentence,may);
  model.asked.length=0;await mc.read(model);assert.deepEqual(model.asked.map(kindOf),missing);assert.equal(mc.row('box').state,'closed');
 }
 // An answer that is no answer is asked for three times.
 for(const [kind,reply,why] of [['which','{"thing":" ","named":[]}',/a sentence called "thing"/],['same','{"answer":"probably"}',/"same", "different" or "cannot_tell"/]]){
  const mc=withBox(t),model=honest();await mc.read(async input=>{const good=await model(input);return kindOf(model.asked.at(-1))===kind?{text:reply}:good;});
  const asked=model.asked.filter(q=>kindOf(q)===kind);assert.equal(asked.length,3);assert.match(asked[1].your_last_reply_was_refused,why);assert.doesNotMatch(JSON.stringify(model.asked.filter(q=>q.sentence)),/Quillfern/);
  assert.deepEqual(mc.closings('box'),[]);assert.match(mc.row('box',true).sentence,may);
  model.asked.length=0;await mc.read(model);assert.deepEqual(model.asked.map(kindOf),kind==='which'?['which','same']:['same']);assert.equal(mc.row('box').state,'closed');
 }
});

test('every round is checked by itself, and a new one asks nothing about those that are settled',async t=>{
 const CARDS='Hand in the crossword cards',words='the puzzle sheets are half filled in',mc=home(t,{now:'2027-02-20T07:00:00Z'}).add('cards',CARDS,{from:'2027-02-01',to:'2027-02-28',repeats:'monthly'});mc.chat('By the way, '+words+'.','Good.');
 const model=ai([{words,about:CARDS,rounds:['none']}]),later=()=>model.asked.splice(0).filter(q=>!q.reminders).map(q=>q.windows?'look':q.reminder.first_day);
 await mc.read(model);assert.match(model.asked.at(-1).system,/only about its round from "first_day" on: words that are about another round say nothing about this one\. Words that end the whole thing \(.+\) are about every round after them too\./);
 assert.deepEqual(later(),['look','2027-02-01']);assert.equal(mc.row('cards',true).claim,'open');
 mc.at('2027-03-02T07:00:00Z');mc.due('check');assert.equal(mc.row('cards',true).claim,'told','nobody asked about March yet');
 await mc.read(model);assert.deepEqual(later(),['look','2027-03-01']);assert.equal(mc.row('cards',true).claim,'open');
});

test('a thing that cannot be started yet is checked as well: a list would say so although it is done',async t=>{
 const words='the ferry people took our booking early',mc=home(t).add('ferry','Book the ferry to Vlissing',{from:'2027-03-20',to:'2027-04-14'});mc.chat('By the way, '+words+'.','Good.');
 const model=ai([{words,about:'Book the ferry to Vlissing',rounds:['none'],check:words}]);await mc.read(model);
 assert.equal(mc.row('ferry').claim,'told');assert.doesNotMatch(mc.due('list'),/you cannot start yet/);
});

test('what was said before it was put back is not given to the check',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-20'}),old={words:'the slats are green',about:FENCE},fresh={words:'the slats have their last coat',about:FENCE};mc.chat('I think the slats are green.','Good.');
 await mc.read(ai([old]));mc.at('2027-03-10T09:00:00Z');mc.due('reopen','fence');
 mc.at('2027-03-12T09:00:00Z');mc.chat('Now the slats have their last coat.','Good.');const model=ai([old,fresh]);await mc.read(model);
 assert.deepEqual(model.asked.find(q=>q.because).exchanges.map(e=>e.person),['Now the slats have their last coat.']);
});

test('a private word is replaced, and its exchange is read all the same',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Odalys from Plumbridge came by. The slats are green now.','Good.');
 const model=ai([{words:'The slats are green now',about:FENCE}]);await mc.read(model,{terms:['odalys','plumbridge']});
 const sent=JSON.stringify(model.asked);assert.match(sent,/\[name\] from \[name\] came by/);assert.doesNotMatch(sent,/odalys|plumbridge/i);assert.equal(mc.row('fence').state,'closed');
});

test('with a name taken out two things can look the same: it is told and never closed',async t=>{
 const terms=['odalys','plumbridge'],words='the letter is in the post';
 for(const [title,doneWhen,said] of [['Write to Odalys','It is sent.',words],['Write the letter','It is on its way to Plumbridge.',words],['Write the letter','It is sent.','the letter to Plumbridge is in the post']]){
  const mc=home(t).add('letter',title,{to:'2027-03-14',doneWhen});mc.chat('By the way, '+said+'.','Good.');
  const hide=text=>text.replace(/odalys|plumbridge/gi,'[name]');await mc.read(ai([{words:hide(said),about:hide(title)}]),{terms});
  assert.deepEqual(mc.closings('letter'),[],title);assert.equal(mc.row('letter').sentence,title+': the last day is 2027-03-14. On 10 March you said: "'+hide(said)+'". So this may already be done.');
 }
});

test('an AI that fails or hangs up changes the words and nothing else',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Good morning.','Good morning.');
 const result=await mc.read(async()=>{throw Error('no answer');});
 assert.equal(result.stopped,'the AI did not answer');assert.match(mc.due('today'),COULD_NOT);
});

test('the workspace is free while the AI is asked',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('The slats are green.','Good.');const answer=ai([{words:'The slats are green',about:FENCE}]);let free=0;
 await mc.read(async input=>{new Store(mc.root).withLock(()=>{free++;});return answer(input);});
 assert.equal(free,answer.asked.length);assert.ok(free>=2,'both questions');assert.equal(mc.row('fence').state,'closed');
});

// ================================================================ putting back

test('reopen puts it back, the same words never close it again, and new ones do',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-20'}),knows=[{words:'the slats are green',about:FENCE}];mc.chat('I think the slats are green.','Good.');
 await mc.read(ai(knows));assert.equal(mc.row('fence').state,'closed');
 mc.at('2027-03-10T09:00:00Z');assert.match(mc.due('reopen','fence'),/^Put back /);assert.equal(mc.row('fence').state,'open');
 fs.rmSync(ledgerFile(mc.root));await mc.read(ai(knows));
 assert.equal(mc.row('fence').state,'open','also when everything is read from the start');assert.equal(mc.row('fence',true).claim,'open');
 mc.at('2027-03-12T09:00:00Z');mc.chat('Now the slats have their last coat.','Good.');await mc.read(ai([...knows,{words:'Now the slats have their last coat',about:FENCE}]));
 assert.equal(mc.row('fence').state,'closed');
});

test('reopen takes back a closing by hand, and one named round of a thing that repeats',async t=>{
 const mc=home(t,{now:'2027-01-01T07:00:00Z'}).add('cards','Hand in the crossword cards',{from:'2027-01-01',to:'2027-01-28',repeats:'monthly'});
 mc.due('done','cards');mc.at('2027-02-02T07:00:00Z');mc.due('check');mc.due('done','cards');
 assert.match(mc.due('reopen','cards','--window','2027-01-01'),/^Put back /);
 assert.deepEqual(mc.closings('cards').map(c=>c.obligation_window),['2027-02-01']);
 assert.match(mc.due('reopen','cards'),/^Put back /);assert.deepEqual(mc.closings('cards'),[]);
});

// ================================================================ every surface

// Every file of the notebook and its tools that takes reminders from the programs that own them. What they print is
// tried below. A new one fails this test: word a reminder by its `sentence`, or ask the gate, try it below, and add it here.
const SURFACES={
 'tools/due.js':'mc-due today, list and state','notebook/core/native-due.mjs':'dueRows, which the others read','notebook/core/deadline-reminders.mjs':'the 08:00 reminders',
 'notebook/core/briefing.mjs':'the morning brief','notebook/core/now-note.mjs':'the Now note','notebook/core/week-check.mjs':'the weekly check','notebook/core/addon-deadlines.mjs':'an add-on\'s own list',
 'notebook/core/query.mjs':'every list of records','notebook/core/chat-context.mjs':'what a chat is given','notebook/core/runtime.mjs':'the notebook\'s own routines',
 'notebook/core/personal-operations.mjs':'finds one by its name, words nothing','notebook/server/main.mjs':'Settings and People, which print the sentence',
 'notebook/server/mcp.mjs':'what an assistant gets from list_records and search_knowledge',
 'notebook/core/due-copy.mjs':'compares two copies, words nothing',
};
const kit=fileURLToPath(new URL('../../',import.meta.url));

test('a surface that words a reminder is known here',()=>{
 const found=[];for(const folder of ['tools','notebook/core','notebook/server','notebook/scripts'])for(const name of fs.readdirSync(path.join(kit,folder)))if(/\.m?js$/.test(name)&&!/^test-/.test(name)){
  if(/\bstateRows\(|\bdueRows\(|[rR]ows\((?:query,)?'deadlines'\)|listableTypes=new Set\(.*'deadlines'/.test(fs.readFileSync(path.join(kit,folder,name),'utf8')))found.push(folder+'/'+name);}
 assert.deepEqual(found.filter(f=>!SURFACES[f]),[],'these take reminders and nobody tried what they say when the chats were not read');
 const page=fs.readFileSync(path.join(kit,'notebook/ui/src/local/PersonalControl.tsx'),'utf8');
 assert.match(page,/\['told','unknown'\]\.includes\(d\.claim\)\?d\.sentence:/,'the list in Settings prints the sentence that says what is not known');
});

// What an assistant gets, one thing a line: a chat, list_records and search_knowledge.
async function givenToAssistants(mc,query,words){
 const index=new SearchIndex(mc.store);try{
  const ask=(name,args)=>mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},{store:mc.store,query,index}).then(r=>JSON.parse(r.result.content[0].text));
  const lines=rows=>rows.map(row=>JSON.stringify(row)).join('\n');
  return {'a chat':lines(chatContext(query,{message:'What have I still got to do?'}).personal.deadlines),'list_records':lines(await ask('list_records',{type:'deadlines'})),
   'search_knowledge':lines((await Promise.all(words.map(word=>ask('search_knowledge',{query:word})))).flat().filter(hit=>hit.type==='deadlines'))};
 }finally{await index.close();}
}

test('with nothing read, no surface words a reminder the way it is worded when it is open',async t=>{
 const mc=home(t),titles=['Paint the garden fence','Return the slide projector','Order the brass hinges','Sign the beehive insurance','Send the choir list'];
 titles.forEach((title,i)=>mc.add('thing-'+i,title,{from:'2027-03-0'+(i+1),...(i===4?{target:'2027-03-10'}:{to:i===0?'2027-03-09':'2027-03-1'+(i+1)})}));
 const addon=addonDeadlines(mc.store,{addon:'shelf',action:'create',key:'k1',title:'Bring back the library books',due:'2027-03-15',cost:'a fine',done_when:'They are back.'});assert.ok(addon);
 mc.chat('Good morning.','Good morning.');mc.store.scan(true);titles.push('Bring back the library books');
 const query=new QueryService(mc.store),hedge=/may already be done|not checked|were not all read/,texts={};
 // what stands there when the chats were read and hold nothing about them
 const openly=()=>createDueCommands({root:mc.root,commandArgs:[],date:mc.day,store:mc.store,copy:false,gate:false}).stateRows(mc.day).map(r=>r.sentence).filter(Boolean);
 const today=openly();assert.equal(today.length,titles.length);
 const rows=mc.commands().stateRows(mc.day);assert.deepEqual(new Set(rows.map(r=>r.claim)),new Set(['unknown']));
 texts['the rows']=rows.map(r=>r.sentence).join('\n');
 texts['mc-due list']=mc.due('list');texts['mc-due state']=mc.due('state');texts['mc-due state --json']=mc.due('state','--json');
 texts['a list of records']=query.rows('deadlines').map(d=>d.sentence).join('\n');
 texts['what is sent']=deadlinesForMessage(mc.store,query.rows('deadlines'),mc.now.getTime()).map(d=>d.sentence).join('\n');
 texts['the Now note']=composeNowNote({day:mc.day,...nowDeadlines(mc.store,mc.day,mc.now)},{max:5000}).text;
 texts['the weekly check']=[...pastLastDay(mc.store,mc.day,rows),...busyDays([{title:'Dentist',start:'2027-03-12T09:00:00Z',end:'2027-03-12T10:00:00Z',calendar:'home'}],rows,'UTC',{from:mc.day,to:'2027-03-17'})].map(f=>f.summary).join('\n');
 texts['the add-on']=addonDeadlines(mc.store,{addon:'shelf',action:'list'}).deadlines.map(d=>d.title+' '+d.sentence).join('\n');
 const given=await givenToAssistants(mc,query,['fence','projector','hinges','beehive','choir','library']);Object.assign(texts,given);
 for(const [surface,text] of Object.entries(given))assert.doesNotMatch(text,/"status":"open"|due_at|target_at|"band"|\bopen\\n/,surface+' says it is open beside its sentence');
 texts['the 08:00 reminders']=remind({},{store:mc.store,query},mc.now.getTime()).lines.join('\n');
 texts['mc-due today, in a crowded week']=mc.due('today');
 assert.match(texts['mc-due today, in a crowded week'],/run out of time this week/);assert.doesNotMatch(texts['mc-due state'],/^OPEN /m);
 for(const [surface,text] of Object.entries(texts)){
  for(const sentence of today){const at=text.indexOf(sentence);assert.ok(at<0||hedge.test(text.slice(at+sentence.length,at+sentence.length+140)),surface+' says it as if it were known: '+sentence);}
  const names=line=>titles.some(title=>line.includes(title))||/^(OPEN\??|UNOPENED) +thing-\d/.test(line);
  for(const line of text.split('\n'))if(names(line))assert.match(surface==='the Now note'?text:line,hedge,surface+': '+line);
  assert.ok(names(text),surface+' was tried with something to say');
 }
});

test('an assistant gets a reminder as it is when its chats were read, and its sentence alone when they say something about it',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-11'}).add('hinges','Order the brass hinges',{to:'2027-03-12'}),words='the slats are half green';mc.chat('Well, '+words+'.','Good.');
 await mc.read(ai([{words,about:FENCE,state:'started',answer:'part',left:'the rest'}]));mc.store.scan(true);
 const given=await givenToAssistants(mc,new QueryService(mc.store),['fence','hinges']);
 for(const [surface,text] of Object.entries(given)){
  const [fence,hinges]=['fence','hinges'].map(word=>text.split('\n').find(line=>line.includes(word))),row=JSON.parse(fence);
  assert.match(row.sentence||row.snippet,/you said: "the slats are half green"\. Left: the rest\./,surface);assert.notEqual(row.status,'open',surface);assert.equal(row.due_at,undefined,surface);
  if(surface!=='search_knowledge'){assert.ok(row.id&&row._hash,surface+' can still close it');assert.equal(JSON.parse(hinges).status,'open',surface);}
 }
});

test('mc-due state has a question mark behind OPEN when it may already be done',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}).add('hinges','Order the brass hinges',{to:'2027-03-14'}),state=()=>mc.due('state').split('\n').map(line=>line.split(/\s+/).slice(0,2).join(' '));
 mc.chat('The left half of the slats is green.','Nice.');assert.deepEqual(state(),['OPEN? fence','OPEN? hinges']);
 await mc.read(ai([{words:'The left half of the slats is green',about:FENCE,state:'started',answer:'part',left:'the right half'}]));assert.deepEqual(state(),['OPEN? fence','OPEN hinges']);
 assert.deepEqual(JSON.parse(mc.due('state','--json')).map(r=>r.state),['open','open']);
});

test('the weekly check reads first, and a reading of this morning is not enough for it',async t=>{
 const mc=home(t,{now:'2027-03-01T07:00:00Z'}).add('fence',FENCE,{to:'2027-03-08'}).add('hinges','Order the brass hinges',{to:'2027-03-08'});mc.at('2027-03-10T07:00:00Z');mc.chat('The slats are green, all of them.','Good.');
 const order=[],check=readFirst=>weekCheck(mc.store,{date:mc.day,now:mc.now,readFirst,readEvents:async()=>{order.push('calendars');return {events:[],notChecked:[]};}}).then(r=>r.problems.map(p=>p.summary));
 const model=ai([{words:'The slats are green, all of them',about:FENCE}]);
 assert.deepEqual(await check(async store=>{order.push('chats');await mc.read(model);store.scan(true);}),['"Order the brass hinges" is open and its last day, 2027-03-08, has passed.']);assert.deepEqual(order.sort(),['calendars','chats']);
 mc.at('2027-03-10T11:00:00Z');assert.equal(mc.row('hinges').claim,'open');const [late]=await check(async()=>{});assert.match(late,COULD_NOT);
});

test('the run that says the reminders each morning has time for the reading and for its turn at the notebook',()=>{
 const program=fs.readFileSync(path.join(kit,'notebook/core/routine-scripts/godspeed_routines.py'),'utf8');
 const limit=Number(program.match(/script, "check", "--godspeed", c\["root"\]\], c, env, timeout=(\d+)\)/)[1]),wait=Number(program.match(/"GODSPEED_LOCK_WAIT_MS": "(\d+)"/)[1]);
 assert.ok(limit*1000>=READ_MS+STOP_AFTER_MS+2*wait+120000,limit+' seconds');
});

test('the time for the reading holds for everything before it, and an assistant\'s three minutes are enough',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),model=path.join(mc.root,'model.cjs');mc.chat('Good morning.','Good morning.');
 fs.writeFileSync(model,'const fs=require("fs");if(process.argv.includes("--check"))console.log(\'{"configured":true}\');else{fs.appendFileSync('+JSON.stringify(path.join(mc.root,'limits'))+',JSON.parse(fs.readFileSync(0,"utf8")).timeout_ms+"\\n");process.exit(1);}');
 const limits=()=>{try{return fs.readFileSync(path.join(mc.root,'limits'),'utf8').trim().split('\n').map(Number);}catch{return [];}};
 const during=async spent=>{let at=0,given=0;const result=await readingProgram({root:mc.root,maxMs:READ_MS,now:mc.now,modelCommand:model,clock:()=>at,collect:async({ms})=>{given=ms;at+=spent;}});return [given,result.calls];};
 assert.deepEqual(await during(110000),[45000,0],'ten seconds are left, and no question is begun');assert.deepEqual(limits(),[]);
 const [given,calls]=await during(45000);assert.ok(given===45000&&calls>0);assert.ok(limits().every(ms=>ms<=75000),'each ends within what is left: '+limits());
});

test('a question asked at the last moment is over, closed and saved before the reading is stopped, and all of it within three minutes',async t=>{
 // The last question over its time, one wait for the workspace to close and one to save, and 20 seconds to write.
 assert.ok(CALL_EXTRA_MS+2*LOCK_MS+20000<=STOP_AFTER_MS);assert.ok(CLOSING_MS<=10000,'half of those 20 seconds are for the closing begun last and the final save');assert.ok(READ_MS+STOP_AFTER_MS<=170000);
 // Those are the numbers that are used: by the two that start the program, by the question, and by the waits.
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),words='the slats are green now';mc.chat('By the way, '+words+'.','Good.');
 let most=0;await readTheRecordFirst(mc.store,{env:{},run:async(_,__,{timeoutMs})=>{most=timeoutMs;}});assert.equal(most,READ_MS+STOP_AFTER_MS);
 assert.match(fs.readFileSync(dueTool,'utf8'),/ms = other \|\| READ_MS;[\s\S]{0,400}timeout: ms \+ STOP_AFTER_MS,/);
 assert.match(fs.readFileSync(path.join(kit,'notebook/scripts/reminder-record.mjs'),'utf8'),/timeoutMs:input\.timeout_ms\+CALL_EXTRA_MS,/);
 // Somebody else is writing all that time: nothing is closed, it is told, and the next reading closes it without a question.
 const waits=[],free=mc.store.withLockAsync;mc.store.withLockAsync=async(_,{timeoutMs})=>{waits.push(timeoutMs);throw Error('Workspace is still being written.');};
 const model=ai([{words,about:FENCE}]),busy=await mc.read(model);mc.store.withLockAsync=free;
 assert.deepEqual([busy.closed,waits],[[],[LOCK_MS,LOCK_MS]]);assert.deepEqual(mc.closings('fence'),[]);
 assert.equal(mc.row('fence',true).sentence,FENCE+': the last day is 2027-03-14. On 10 March you said: "'+words+'". So this may already be done.');
 const before=model.asked.length;await mc.read(model);assert.equal(model.asked.length,before);assert.equal(mc.row('fence').state,'closed');
});

test('no more is closed in one reading than there is time for: the others are told, and the next reading closes them without a question',async t=>{
 const mc=home(t),names=['thing-1','thing-2','thing-3','thing-4'],title=slug=>'Put away '+slug;
 for(const slug of names){mc.add(slug,title(slug),{to:'2027-03-14'});mc.chat('By the way, '+slug+' is in the shed.','Good.');}
 const model=ai(names.map(slug=>({words:slug+' is in the shed',about:title(slug)}))),open=()=>names.filter(slug=>mc.row(slug).state!=='closed');
 // By this clock three eighths of the time for closing have passed each time somebody looks.
 let at=0;const first=await mc.read(model,{maxCalls:100,maxMs:1e9,clock:()=>at+=CLOSING_MS*3/8});assert.equal(first.closed.length,2);assert.equal(open().length,2);
 for(const slug of open())assert.equal(mc.row(slug,true).sentence,title(slug)+': the last day is 2027-03-14. On 10 March you said: "'+slug+' is in the shed". So this may already be done.');
 const before=model.asked.length,second=await mc.read(model);assert.equal(second.closed.length,2);assert.deepEqual(open(),[]);assert.equal(model.asked.length,before);
});

test('the brief\'s writer is not given a reminder that may be done',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-11'}).add('hinges','Order the brass hinges',{to:'2027-03-12'}),words='the slats are half green';mc.chat('Well, '+words+'.','Good.');
 await mc.read(ai([{words,about:FENCE,state:'started',answer:'part',left:'the rest'}]));
 const source=fs.readFileSync(path.join(kit,'notebook/core/briefing.mjs'),'utf8');assert.match(source,/deadlines:deadlinesForMessage\([^)]*\)\)?\.filter\(mayBeCalledOpen\)/);
 const {mayBeCalledOpen}=await import('../core/deadline-reminders.mjs');
 const given=deadlinesForMessage(mc.store,new QueryService(mc.store).rows('deadlines'),mc.now.getTime()).filter(mayBeCalledOpen);
 assert.deepEqual(given.map(d=>d.title),['Order the brass hinges']);
});

// ================================================================ what was said earlier the same day

// Three reminders said as open at 08:00. At 08:30 a chat finishes one and half of another, and at 09:00 it is read.
async function afterEight(t){
 const mc=home(t,{now:'2027-03-10T07:50:00Z'}).add('fence',FENCE,{to:'2027-03-11'}).add('hinges','Order the brass hinges',{to:'2027-03-11'}).add('choir','Send the choir list',{to:'2027-03-11'});
 mc.chat('Good morning.','Good morning.');await mc.read(silent);mc.at('2027-03-10T08:00:00Z');mc.store.scan(true);mc.query=new QueryService(mc.store);
 mc.eight=remind({},{store:mc.store,query:mc.query},mc.now.getTime()).lines;assert.equal(mc.eight.length,3);for(const line of mc.eight)assert.doesNotMatch(line,/already be done|you said/);
 mc.at('2027-03-10T08:30:00Z');mc.chat('The slats are green, all of them. Two of the brass things are here.','Good.');
 mc.knows=[{words:'The slats are green, all of them',about:FENCE},{words:'Two of the brass things are here',about:'Order the brass hinges',state:'started',answer:'part',left:'the other two'}];
 mc.at('2027-03-10T09:00:00Z');await mc.read(ai(mc.knows));mc.store.scan(true);
 mc.brief=(write=()=>'One made-up step is ready for you today.\n\nNext: walk 20 minutes after lunch.')=>{
  const provider=async input=>{if(input.kind==='brief-verification')return {passed:true,reason:'Made-up sources checked.'};mc.given=input.context;return write();};
  return briefing({id:'brief-of-nine'},{store:mc.store,query:mc.query,provider:jsonWriter(provider),now:mc.now});};
 mc.log=slug=>mc.store.list('deadlines').find(d=>d.native_slug===slug).log;
 return mc;
}
const TICKED='Ticked off: '+FENCE+': on 10 March you said: "The slats are green, all of them". If that is wrong, tell me and I put it back.';
const HALF='Order the brass hinges: the last day is 2027-03-11. On 10 March you said: "Two of the brass things are here". Left: the other two.';

test('the brief asks again about every date said earlier that day, and never repeats the line',async t=>{
 const mc=await afterEight(t),eight=Object.fromEntries(['fence','hinges','choir'].map((word,i)=>[word,mc.eight.find(line=>line.includes(word))])),text=sentNote(mc.store,await mc.brief()).content;
 assert.ok(!text.includes(eight.fence)&&!text.includes(eight.hinges),text);for(const line of [TICKED,HALF,eight.choir])assert.ok(text.split('\n').includes(line),line+'\n'+text);
 assert.deepEqual(mc.given.due_lines,[TICKED,eight.choir,HALF]);
 const given=JSON.stringify(mc.given);assert.ok(!given.includes(eight.fence)&&!given.includes(eight.hinges),'nothing its writer reads repeats them either');
 // The brief carried all three, so the reminders of that morning say none of them again.
 assert.match(mc.log('fence'),/SAID ticked-off-brief /);assert.match(mc.log('hinges'),/SAID morning-brief/);assert.doesNotMatch(mc.due('today'),/fence|hinges|choir/i);
 // Read again in the afternoon, and given to the writer of the next day.
 mc.at('2027-03-10T15:00:00Z');mc.chat('And the singers have their names on paper.','Good.');await mc.read(ai([...mc.knows,{words:'And the singers have their names on paper',about:'Send the choir list'}]));
 const later=savedBriefToday(mc.store,mc.now).note.content;assert.doesNotMatch(later,/choir/);assert.ok(later.includes(HALF)&&later.includes('One made-up step'),later);
 mc.at('2027-03-11T09:00:00Z');await mc.read(silent);await mc.brief(()=>'Another made-up step is ready for you today.\n\nNext: walk 30 minutes after lunch.');
 assert.match(mc.given.previous.at(-1).content,/One made-up step/);assert.doesNotMatch(JSON.stringify([mc.given.previous,mc.given.day_notes]),/hinges|choir|fence/i);
});

test('what the chats closed counts as said only after the note that says it is saved',async t=>{
 const mc=await afterEight(t),said=()=>/SAID ticked-off/.test(mc.log('fence'));
 await assert.rejects(mc.brief(()=>{throw Error('The made-up AI hung up');}));mc.store.scan(true);assert.equal(said(),false,'a brief that was never written said nothing');
 const save=mc.store.save;mc.store.save=function(type,...rest){if(type==='notes')throw Error('The disk is full');return save.call(this,type,...rest);};
 assert.throws(()=>remind({},{store:mc.store,query:mc.query},mc.now.getTime()),/The disk is full/);mc.store.save=save;mc.store.scan(true);assert.equal(said(),false);
 const first=remind({},{store:mc.store,query:mc.query},mc.now.getTime());assert.equal(first.lines[0],TICKED);assert.ok(said());
 assert.ok(!remind({},{store:mc.store,query:mc.query},mc.now.getTime()+3600000).lines.includes(TICKED),'the hourly run says it once');
 assert.match(mc.store.get('notes',first.record_id).content,/Ticked off: /);assert.match(mc.due('today'),/^TICKED OFF +Paint the garden fence/,'the same page on the same day');
});

// ================================================================ where nothing is read, nothing changes

test('without an AI, and without kept chats, every line is what it was',async t=>{
 for(const setting of [{ai:false},{archive:false},{ai:false,archive:false}]){
  const mc=home(t,setting).add('fence',FENCE,{from:'2027-02-01',to:'2027-03-12'}).add('choir','Send the choir list',{from:'2027-03-01',target:'2027-03-10'}).add('cards','Hand in the crossword cards',{from:'2027-01-01',to:'2027-01-28',repeats:'monthly'});
  if(setting.archive!==false)mc.chat('The fence is painted.','Good.');
  const plain=(...args)=>{const out=[],log=console.log;console.log=(...a)=>out.push(a.join(' '));try{createDueCommands({root:mc.root,commandArgs:args,date:mc.day,store:mc.store,copy:false,gate:false}).run();}finally{console.log=log;}return out.join('\n');};
  assert.equal(await readTheRecordFirst(mc.store,{env:{},run:()=>{throw Error('nothing is started');}}),false,'nobody reads');
  for(const args of [['list'],['state'],['state','--json']])assert.equal(mc.due(...args),plain(...args),JSON.stringify(setting)+' '+args);
  assert.match(mc.due('today'),/^- |[A-Z]/);assert.doesNotMatch(mc.due('list')+mc.due('today'),/your chats/);
  assert.match(mc.row('fence',true).sentence,/^Paint the garden fence: 3 days left, and the last one is 2027-03-12\.$/);
 }
});

test('an AI that was disconnected later: what was found stays said, the rest is worded as always',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}).add('hinges','Order the brass hinges',{to:'2027-03-15'}),words='half of the slats are green';mc.chat('Well, '+words+'.','Good.');
 await mc.read(ai([{words,about:FENCE,state:'started',answer:'part',left:'the other half'}]));
 fs.rmSync(path.join(mc.root,'.godspeed','provider.json'));mc.at('2027-03-13T07:00:00Z');
 assert.equal(mc.row('hinges',true).claim,'off');assert.equal(mc.row('fence',true).claim,'told');
});

// ================================================================ another moment, another machine

test('GODSPEED_NOW is the moment everything happens in: what was said after it does not exist',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Good morning.','Good morning.');mc.chat('The slats are green.','Good.',{at:'2027-03-11T12:00:00'});
 const model=ai([{words:'The slats are green',about:FENCE}]);
 mc.at('2027-03-10T08:00:00Z');await mc.read(model,{now:undefined});assert.doesNotMatch(JSON.stringify(model.asked),/slats/);assert.equal(mc.row('fence',true).claim,'open');
 assert.equal(readLedger(mc.root).began,'2027-03-10T08:00:00.000Z');
 mc.at('2027-03-11T13:00:00Z');assert.equal(mc.row('fence',true).claim,'unknown');await mc.read(model,{now:undefined});assert.equal(mc.row('fence').state,'closed');
});

test('a machine that does not read uses the record the other one wrote, until something new was said',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}).add('hinges','Order the brass hinges',{to:'2027-03-15'}),words='half of the slats are green';mc.chat('Well, '+words+'.','Good.');
 await mc.read(ai([{words,about:FENCE,state:'started',answer:'part',left:'the other half'}]));
 const record=mc.store.get(RECORD_TYPE,RECORD_ID);assert.ok(record.reminders.fence.read_at);assert.deepEqual(mc.store.list('record_history').filter(r=>r.record_type===RECORD_TYPE),[],'it keeps no history copies');
 // The other machine: the same notebook and chats, no ledger of its own, and another name.
 fs.rmSync(ledgerFile(mc.root));mc.store.commit([mc.store.prepare(RECORD_TYPE,{...record,written_by:'the-server'},record)]);
 const gate=()=>createReminderGate({root:mc.root,store:mc.store,now:mc.now});
 const window=slug=>({from:'2027-03-10',to:slug==='fence'?'2027-03-14':'2027-03-15'});
 assert.equal(gate().claim({slug:'hinges',strip:window('hinges'),strict:false}).claim,'open');
 assert.equal(gate().claim({slug:'fence',strip:window('fence'),strict:false}).told.left,'the other half');
 mc.at('2027-03-10T09:00:00Z');mc.chat('And the brass things are on their way.','Good.');
 assert.equal(gate().claim({slug:'hinges',strip:window('hinges'),strict:false}).claim,'unknown');
});

test('another program asks the gate the way it is written down for it',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Good morning.','Good morning.');
 // require() of the module, as a program outside this repository calls it: nothing in it may wait.
 const gate=require_('../core/reminder-record.mjs').createReminderGate({root:mc.root,store:mc.store,now:mc.now}),what={slug:'fence',strip:{from:'2027-03-10',to:'2027-03-14',target:'',moved:''}};
 const say=more=>gate.say({...what,title:FENCE,day:mc.day,sentence:'Paint it today.',...more});
 assert.equal(say(),FENCE+': the last day is 2027-03-14. I could not check your chats, so this may already be done.');
 await mc.read(silent);const later=require_('../core/reminder-record.mjs').createReminderGate({root:mc.root,store:mc.store,now:mc.now});
 assert.deepEqual(later.claim(what),{claim:'open'});assert.equal(later.say({...what,title:FENCE,day:mc.day,sentence:'Paint it today.'}),'Paint it today.');
});

// ================================================================ a machine whose chats stopped arriving

// A machine the person talked on, on each of the `days` days before its collector last ran, and what it wrote down then.
function attic(mc,{days=9,at='2027-03-05T18:00:00Z',machine='attic',...more}={}){
 const folder=path.join(mc.root,'prompts','archive'),last=Date.parse(at);fs.mkdirSync(path.join(folder,'status'),{recursive:true});
 fs.writeFileSync(path.join(folder,machine+'-2027-03.jsonl'),Array.from({length:days},(_,i)=>JSON.stringify({id:machine+'-'+i,at:new Date(last-i*86400000-3600000).toISOString().slice(0,19),machine,tool:'chat',project:'home',text:'Please sort these names.',answer:'Sorted.'})).join('\n')+'\n');
 fs.writeFileSync(path.join(folder,'status',machine+'.json'),JSON.stringify({at,machine,ok:true,error:null,...more}));
}
const QUIET='The chats from attic last arrived on Friday, 18:00. What you finished there since then is not known here.';

test('a machine the person uses most days is silent after a day without a run, or after a run that failed',t=>{
 const mc=home(t),silent=(moment='2027-03-10T07:00:00Z')=>silentMachines(mc.root,new Date(moment)).map(s=>[s.machine,new Date(s.at).toISOString()]),since=[['attic','2027-03-05T18:00:00.000Z']];
 assert.deepEqual(silent(),[],'no machine says when it ran');
 attic(mc);assert.deepEqual(silent(),since);assert.deepEqual(silent('2027-03-06T19:00:00Z'),[],'25 hours: its file travels once a day');assert.deepEqual(silent('2027-03-06T21:00:00Z'),since);
 assert.deepEqual(silent('2027-03-19T17:00:00Z'),since);assert.deepEqual(silent('2027-03-19T19:00:00Z'),[],'two weeks: out of use');assert.deepEqual(silent('2027-03-05T17:00:00Z'),[],'a moment before that run');
 attic(mc,{days:6});assert.deepEqual(silent(),[],'not used on most days');attic(mc,{days:7});assert.deepEqual(silent(),since);
 // The run of an hour ago failed: the last chat that arrived says since when.
 attic(mc);fs.writeFileSync(path.join(mc.root,'prompts','archive','status','attic.json'),JSON.stringify({at:'2027-03-10T06:00:00Z',machine:'attic',ok:false,error:'no working python'}));
 assert.deepEqual(silent(),[['attic','2027-03-05T17:00:00.000Z']]);
 fs.writeFileSync(path.join(mc.root,'prompts','archive','status','attic.json'),'half a file');assert.deepEqual(silent(),[]);
});

test('when the chats of a machine stopped arriving, every message about reminders says so, once',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-11'}).add('hinges','Order the brass hinges',{to:'2027-03-11'});mc.chat('Good morning.','Good morning.');
 assert.ok(addonDeadlines(mc.store,{addon:'shelf',action:'create',key:'k1',title:'Bring back the library books',due:'2027-03-15',cost:'a fine',done_when:'They are back.'}));
 attic(mc);await mc.read(silent);mc.store.scan(true);const query=new QueryService(mc.store),texts={};
 const gate=createReminderGate({root:mc.root,store:mc.store,now:mc.now});assert.deepEqual(gate.claim({slug:'fence',strip:{from:mc.day,to:'2027-03-11'}}),{claim:'open',silent:{machine:'attic',at:'2027-03-05T18:00:00.000Z'}});
 assert.equal(gate.say({slug:'fence',strip:{from:mc.day,to:'2027-03-11'},title:FENCE,day:mc.day,sentence:'Paint it.'}),'Paint it.','it is said beside the sentences, not in each');
 texts['mc-due list']=mc.due('list');texts['mc-due state']=mc.due('state');
 texts['the Now note']=composeNowNote({day:mc.day,...nowDeadlines(mc.store,mc.day,mc.now)}).text;
 texts['the weekly check']=weekCheckText(await weekCheck(mc.store,{date:mc.day,now:mc.now,readEvents:async()=>({events:[],notChecked:[]})}));
 const note=mc.store.get('notes',remind({},{store:mc.store,query},mc.now.getTime()).record_id);texts['the 08:00 reminders']=note.content;
 texts['mc-due today']=mc.due('today');
 for(const [surface,text] of Object.entries(texts)){assert.match(text,/fence|hinges|library/i,surface+' says something');assert.equal(text.split(QUIET).length,2,surface+': '+text);}
 // For a program and an assistant it is beside each reminder, and nothing there calls it open.
 assert.ok(JSON.parse(mc.due('state','--json')).every(row=>row.silent===QUIET));assert.equal(addonDeadlines(mc.store,{addon:'shelf',action:'list'}).deadlines[0].silent,QUIET);assert.ok(query.rows('deadlines').every(d=>d.silent===QUIET));
 for(const [surface,text] of Object.entries(await givenToAssistants(mc,query,['fence','hinges','library'])))for(const line of text.split('\n')){assert.ok(line.includes(QUIET),surface+': '+line);assert.doesNotMatch(line,/"status":"open"|due_at/,surface);}
 // The brief: beside its date lines, and its writer does not get the reminders. Read again once the chats arrived, it is gone.
 let given=null;const write=async input=>{if(input.kind==='brief-verification')return {passed:true,reason:'Made-up sources checked.'};given=input.context;return 'One made-up step is ready for you today.\n\nNext: walk 20 minutes after lunch.';};
 const text=sentNote(mc.store,await briefing({id:'brief-quiet'},{store:mc.store,query,provider:jsonWriter(write),now:mc.now})).content;
 assert.equal(text.split(QUIET).length,2,text);assert.match(text,/fence/);assert.deepEqual(given.deadlines,[]);assert.equal(given.due_lines.at(-1),QUIET);
 assert.equal(savedBriefToday(mc.store,mc.now).note.content.split(QUIET).length,2);
 attic(mc,{at:'2027-03-10T06:30:00Z'});await mc.read(silent);const later=savedBriefToday(mc.store,mc.now).note.content;assert.match(later,/fence/);assert.doesNotMatch(later,/last arrived/);assert.doesNotMatch(mc.due('list'),/last arrived/);
});

test('two silent machines are one line, and without an AI nothing is said of them',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('Good morning.','Good morning.');attic(mc);attic(mc,{machine:'cellar',at:'2027-02-28T09:30:00Z'});await mc.read(silent);
 const line=()=>createReminderGate({root:mc.root,store:mc.store,now:mc.now}).silent();
 assert.equal(line(),'The chats from cellar last arrived on 28 February, 09:30, and those from attic on Friday, 18:00. What you finished there since then is not known here.');
 mc.store.save('settings',{id:'installation',timezone:'Europe/Berlin'});assert.match(line(),/Friday, 19:00/);
 fs.rmSync(path.join(mc.root,'.godspeed','provider.json'));assert.equal(line(),'');assert.doesNotMatch(mc.due('list'),/last arrived/);
});

// ================================================================ what this computer has not filed yet

// A computer whose collector files chats for this mission control, and a stand-in for that collector: it writes down how
// it was started, and after `slow` milliseconds files one chat.
function collecting(t,mc,{slow=0,device='',target=mc.root,machine=os.hostname()}={}){
 const home=path.join(mc.root,'home'),status=path.join(mc.root,'prompts','archive','status'),collector=path.join(mc.root,'collector.cjs'),started=path.join(mc.root,'started.json');
 fs.mkdirSync(path.join(home,'.godspeed'),{recursive:true});fs.mkdirSync(status,{recursive:true});fs.writeFileSync(path.join(home,'.godspeed','prompt-harvest-godspeed'),target+'\n');fs.writeFileSync(path.join(home,'.godspeed','device.env'),device);
 if(machine)fs.writeFileSync(path.join(status,machine.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')+'.json'),'{}');
 const row={id:'just-now',at:mc.now.toISOString().slice(0,19),machine:'desk',tool:'chat',project:'home',text:'The slats are green.',answer:'Good.'};
 fs.writeFileSync(collector,'const fs=require("fs");fs.writeFileSync('+JSON.stringify(started)+',JSON.stringify({args:process.argv.slice(2),machine:process.env.GODSPEED_MACHINE,root:process.env.GODSPEED_DIR,job:process.env.GODSPEED_MACHINE_RUN||""}));setTimeout(()=>fs.writeFileSync('+JSON.stringify(path.join(mc.root,'prompts','archive','here-2027-03.jsonl'))+','+JSON.stringify(JSON.stringify(row)+'\n')+'),'+slow+');');
 return {home,collector,started:()=>{try{return JSON.parse(fs.readFileSync(started,'utf8'));}catch{return null;}}};
}
const plainly=()=>{const env={...process.env};for(const name of Object.keys(env))if(/^GODSPEED_/.test(name))delete env[name];return env;};

test('before it reads, the program has this computer file the chats of the last hour',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'}),here=collecting(t,mc),model=path.join(mc.root,'model.cjs');
 fs.writeFileSync(model,'if(process.argv.includes("--check"))console.log(\'{"configured":true}\');else process.exit(1);');
 const collect=options=>collectHere({...options,...here,env:{...plainly(),GODSPEED_MACHINE_RUN:'1'}});
 await readingProgram({root:mc.root,maxMs:20000,maxCalls:1,now:mc.now,modelCommand:model,collect});
 assert.deepEqual(here.started(),{args:['--no-push'],machine:os.hostname(),root:mc.root,job:''});
 assert.ok(readLedger(mc.root).blocks.some(b=>b.keys.flat().some(key=>key.startsWith('just-now:'))),'the reading had the chat in it');
});

test('only a computer that files chats for this mission control collects, and never for a replayed moment',async t=>{
 const started=async(options,env={})=>{const mc=home(t),here=collecting(t,mc,options);await collectHere({root:mc.root,...here,env:{...plainly(),...env}});return here.started();};
 assert.equal(await started({},{GODSPEED_NOW:'2027-03-10T07:00:00Z'}),null);assert.equal(await started({target:os.tmpdir()}),null,'it files them somewhere else');
 assert.equal(await started({machine:''}),null,'it never filed any');assert.equal(await started({device:'GODSPEED_PROMPT_ARCHIVE=off\n'}),null,'the archive is off');assert.equal(await started({},{GODSPEED_PROMPT_ARCHIVE:'no'}),null);
 assert.equal((await started({machine:'The Attic',device:'export GODSPEED_MACHINE="The Attic"\n'})).machine,'The Attic');
 assert.equal((await started({machine:'vps'},{GODSPEED_DEVICE:'vps'})).machine,'vps','a server files them under the name it was given');
});

test('a collector that takes too long is not waited for and not stopped, and one that fails changes nothing',async t=>{
 const mc=home(t),here=collecting(t,mc,{slow:2500}),began=Date.now();
 assert.equal(await collectHere({root:mc.root,...here,env:plainly(),ms:600}),false);assert.ok(Date.now()-began<2400);
 const filed=path.join(mc.root,'prompts','archive','here-2027-03.jsonl');for(let i=0;i<60&&!fs.existsSync(filed);i++)await new Promise(resolve=>setTimeout(resolve,100));assert.ok(fs.existsSync(filed),'it finished its work');
 fs.writeFileSync(here.collector,'process.exit(3);');assert.equal(await collectHere({root:mc.root,...here,env:plainly()}),false);
});

// ================================================================ the real programs, one after the other

test('mc-due check reads the chats with the connected AI before it takes the workspace, and closes what they say',async t=>{
 const mc=home(t).add('fence',FENCE,{to:'2027-03-14'});mc.chat('The slats are green, all of them.','Good.');delete process.env.GODSPEED_NOW;
 const model=ai([{words:'The slats are green, all of them',about:FENCE}]);
 const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const {text}=await model({prompt:JSON.parse(body).messages.at(-1).content});res.end(JSON.stringify({choices:[{message:{content:text}}]}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 fs.writeFileSync(path.join(mc.root,'.godspeed','provider.json'),JSON.stringify({url:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',key:'made-up-key',model:'made-up-model'}));
 const run=(args,more={},tool=dueTool)=>new Promise(resolve=>{const child=spawn(process.execPath,[tool,...args,'--godspeed',mc.root],{env:{...process.env,GODSPEED_NOW:'2027-03-10T08:00:00Z',GODSPEED_RECORD_MS:'60000',...more},windowsHide:true});let out='';child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>out+=c);child.once('close',code=>resolve({code,out}));});
 const unread=await run(['check'],{GODSPEED_RECORD_MS:'0'});assert.equal(unread.code,0,unread.out);assert.equal(model.asked.length,0,'with no time to read, it does not');
 assert.match((await run(['today'])).out,COULD_NOT);
 const check=await run(['check']);assert.equal(check.code,0,check.out);assert.ok(model.asked.length>=2);
 assert.match((await run(['today'])).out,/^TICKED OFF +Paint the garden fence: on 10 March you said: "The slats are green, all of them"/);
 // The weekly check reads what was said since.
 mc.store.scan(true);mc.add('hinges','Order the brass hinges',{from:'2027-03-01',to:'2027-03-08'});mc.chat('Anything new?','No.');const before=model.asked.length;
 const week=await run([],{},path.join(kit,'notebook/scripts/week-check.mjs'));assert.equal(week.code,0,week.out);assert.ok(model.asked.length>before);assert.match(week.out,/"Order the brass hinges" is open and its last day/);
});
