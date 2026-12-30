// THE SOURCES LIST OF A BRIEF THAT CITES NEWS (#1645). On 2.0.0 two real runs of the news scenario each ended
// with one language whose brief had no Sources list. The renderer writes the list; a check's finding or a cut
// can take its heading, an entry or the whole list out of a brief whose lines still carry "[n]" tags, and a
// reviewer can rewrite the heading into another spelling or language. The list is now put right from the tags
// that stand in the brief, from the links that were read, and a brief that cites nothing gets none.
// The AI here is a stand-in; everything in it is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {saveBriefSource,addItems,writeStatus} from '../core/brief-items.mjs';
import {givenLinks,settleSources} from '../core/brief-writing.mjs';
import {useMailApi} from '../core/brief-mail.mjs';
import {words} from '../core/brief-words.mjs';
import {sentNote} from './sent-brief.mjs';

const A={n:1,id:'a',url:'https://www.a.invalid/one'},B={n:2,id:'b',url:'https://b.invalid/two'};
const HINT='Answer with the option\'s number.';
const opts={reply:HINT};

test('a brief that cites a link but lost its whole list gets the list back, once, under its heading',()=>{
 const lost='A fictional story. [1]\nAnother one. [2]\n\n'+HINT;
 const out=settleSources(lost,[A,B],'Sources',opts);
 assert.equal(out,'A fictional story. [1]\nAnother one. [2]\n\nSources:\n[1] a.invalid, https://www.a.invalid/one\n[2] b.invalid, https://b.invalid/two\n\n'+HINT);
 assert.equal(settleSources(out,[A,B],'Sources',opts),out,'settling it again changes nothing');
});

test('a brief that cites nothing gets no list, and an orphan list or an unread source goes',()=>{
 assert.equal(settleSources('Nothing was cited here.',[A],'Sources',opts),'Nothing was cited here.');
 assert.equal(settleSources('Nothing cited.\n\nSources:\n[1] a.invalid, '+A.url,[A],'Sources',opts),'Nothing cited.');
 const invented='A line. [1] [3]\n\nSources:\n[1] Fictional A, '+A.url+'\n[3] Never read, https://never-read.invalid/x';
 assert.equal(settleSources(invented,[A],'Sources',opts),'A line. [1] [3]\n\nSources:\n[1] Fictional A, '+A.url);
});

test('a heading in another spelling or language, or with no colon, becomes the brief\'s own heading',()=>{
 for(const heading of ['Quellen:','SOURCES','**Sources:**','## Fuentes','Sources :','सूत्र','स्रोत:']){
  const text='A story. [1]\n\n'+heading+'\n[1] Fictional A, '+A.url;
  const out=settleSources(text,[A],'Sources',opts);
  if(heading==='सूत्र'){assert.ok(out.includes(heading));continue;} // not a heading of any language
  assert.equal(out,'A story. [1]\n\nSources:\n[1] Fictional A, '+A.url,heading);
 }
 const hindi=words('hi','label.sources');
 assert.equal(settleSources('कहानी। [1]\n\nSources:\n[1] A, '+A.url,[A],hindi,opts),'कहानी। [1]\n\n'+hindi+':\n[1] A, '+A.url);
});

test('a heading taken out leaves its entries under a new one; a list in the middle moves to the end; a second list is one',()=>{
 const orphan='A story. [1]\n\n[1] Fictional A, '+A.url;
 assert.equal(settleSources(orphan,[A],'Sources',opts),'A story. [1]\n\nSources:\n[1] Fictional A, '+A.url);
 const middle='First. [1]\n\nSources:\n[1] Fictional A, '+A.url+'\n\nSecond. [2]\n\n'+HINT;
 assert.equal(settleSources(middle,[A,B],'Sources',opts),'First. [1]\n\nSecond. [2]\n\nSources:\n[1] Fictional A, '+A.url+'\n[2] b.invalid, '+B.url+'\n\n'+HINT);
 const twice='First. [1]\n\nSources:\n[1] Fictional A, '+A.url+'\n\nSources:\n[1] Fictional A, '+A.url+'\n[1] Fictional A again, '+A.url;
 assert.equal(settleSources(twice,[A],'Sources',opts),'First. [1]\n\nSources:\n[1] Fictional A, '+A.url);
 // A story brought back later can name the same page under a new number: each number in the text keeps its line.
 const again={...A,n:3};
 assert.equal(settleSources('First. [1] Later. [3]',[A,again],'Sources',opts),'First. [1] Later. [3]\n\nSources:\n[1] '+new URL(A.url).hostname.replace(/^www\./,'')+', '+A.url+'\n[3] '+new URL(A.url).hostname.replace(/^www\./,'')+', '+A.url);
});

test('givenLinks with the settling keeps the links of the tags that stand, even when the list was lost',()=>{
 const kept=givenLinks('A story. [2]\n\nAnother. [1]',[A,B],'Sources',[],{},opts);
 assert.deepEqual(kept.links.map(l=>l.url),[A.url,B.url]);
 assert.match(kept.text,/\nSources:\n\[1\] .*\n\[2\] /);
 const none=givenLinks('No tag left.\n\nSources:\n[1] A, '+A.url,[A],'Sources',[],{},opts);
 assert.equal(none.text,'No tag left.');assert.deepEqual(none.links,[]);
});

// The real run: a morning of mail, one with a link the writer cites, and a check that flags a line of the list.
const NOW=new Date('2026-12-08T07:00:00Z'),TODAY='2026-12-08';
const HEALTH='There are no fresh health observations to report.';
const LINK='https://mail.invalid/fictional-0';
const ENTRY='[1] Fictional Person 0, '+LINK;
function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-sources-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 store.save('goals',{id:'g1',title:'Fictional garden ready by spring',status:'adopted'});
 const undo=useMailApi({gmailState:()=>({connected:true,kind:'gmail',address:'me@example.invalid'})});t.after(undo);
 const at=new Date(NOW.getTime()-600000).toISOString();
 saveBriefSource(store,{id:'gmail',kind:'mail',label:'Gmail'});
 addItems(root,{source:{id:'gmail',kind:'mail',note:null},day:TODAY,items:[{ref:'m-0',at,from:'Fictional Person 0 <person0@example.invalid>',what:'Fictional mail 0 about the fictional garden plan.',link:LINK}],now:NOW});
 writeStatus(root,{gmail:{source:'gmail',label:'Gmail',kind:'mail',collected_at:NOW.toISOString(),ok:true,error_kind:null,error:null,count:1,left_out:0}});
 return {root,store,query:new QueryService(store)};
}
const writer=input=>{
 const mail=input.context.items.find(i=>i.kind==='mail');
 return JSON.stringify({main:[],world:[],more:0,day:[{text:'Fictional Person 0 wrote about the fictional garden.',cites:[mail.id]},{text:HEALTH,cites:['health']}],triage:[{id:mail.id,disposition:'reference',reason:'Fictional information only.'}]});
};
// A check that refuses one line while it stands in the draft, as a reviewer that did not know the program wrote it.
const flagging=line=>input=>{
 const there=input.context.draft.split('\n').some(l=>l.trim()===line);
 return there?{passed:false,reason:'This line has no support.',rejection_scope:'source-claims',rejected_source_ids:[],findings:[{sentence:line,problem:'wording',reason:'Not supported by the items.'}]}:{passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
};
async function run(env,{check,repair=()=>({sentence:''})}){
 const provider=async input=>{if(input.kind==='brief-verification'||input.kind==='brief-delivery-verification')return check(input);if(input.kind==='brief-sentence-repair')return repair(input);return writer(input);};
 const result=await briefing({id:'brief-sources'},{store:env.store,query:env.query,provider,now:NOW});
 return {result,note:result.brief_day?sentNote(env.store,result):null};
}
const lists=text=>text.split('\n').filter(l=>/^(Sources|Quellen):?$/.test(l.trim()));

test('a reviewer\'s finding on the Sources heading, dropped by the repair, does not cost the brief its list',async t=>{
 const env=workspace(t);
 const {note,result}=await run(env,{check:flagging('Sources:')});
 assert.ok(note&&!result.fallback);
 assert.match(note.content,/^Fictional Person 0 wrote about the fictional garden\. \[1\]$/m);
 assert.deepEqual(lists(note.content),['Sources:']);
 assert.ok(note.content.includes('\nSources:\n'+ENTRY),note.content);
});

test('a heading the repair rewrote into another language is the brief\'s own heading again, once',async t=>{
 const env=workspace(t);
 const {note}=await run(env,{check:flagging('Sources:'),repair:()=>({sentence:'Quellen:'})});
 assert.ok(note);
 assert.doesNotMatch(note.content,/Quellen/);
 assert.deepEqual(lists(note.content),['Sources:']);
 assert.ok(note.content.includes('\nSources:\n'+ENTRY),note.content);
});

test('an entry the repair dropped is written again from the link that was read',async t=>{
 const env=workspace(t);
 const {note}=await run(env,{check:flagging(ENTRY)});
 assert.ok(note);
 assert.deepEqual(lists(note.content),['Sources:']);
 assert.ok(note.content.includes('\nSources:\n[1] mail.invalid, '+LINK),note.content);
});

test('a brief whose writer cites nothing gets no Sources list',async t=>{
 const env=workspace(t);
 const provider=async input=>{if(input.kind.includes('verification'))return {passed:true,reason:'ok',rejection_scope:'non-source',rejected_source_ids:[]};return JSON.stringify({main:[],world:[],more:0,day:[{text:'A fictional line that cites nothing.',cites:[]},{text:HEALTH,cites:['health']}],triage:[]});};
 const result=await briefing({id:'brief-sources-none'},{store:env.store,query:env.query,provider,now:NOW});
 const note=sentNote(env.store,result);
 assert.doesNotMatch(note.content,/^Sources:?$/m);
});
