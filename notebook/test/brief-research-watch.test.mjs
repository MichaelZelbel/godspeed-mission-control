// WHAT A RESEARCH WATCH FINDS REACHES THE MORNING BRIEF. The research-watch recipe (skills/research-watch)
// writes watch/<name>/findings.md and promises "the morning brief reads findings", but the brief the notebook
// writes (`godspeed-brief`, every server and desktop install) read the notebook's own page watches only, so a
// finding of a research watch never arrived. Now the brief tells at most two a morning, once, from the active
// watches (core/brief-watch-findings.mjs). The AI is a stand-in; the watches, links and findings are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {sentBrief} from '../core/brief-sent.mjs';
import {parseFindings,openFindings,findingsForBrief,findingLine,markFindingsTold,toldFile,MAX_BYTES} from '../core/brief-watch-findings.mjs';

const HEALTH='There are no fresh fictional health observations to report.';
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
const URGENT='Fictional Garden Co. ends the free plan on 1 February.';
const USEFUL='Fictional Soil Ltd. now ships to the fictional north.';
const BACKGROUND='Fictional Rain Inc. wrote a fictional blog post.';
const RESOLVED='Fictional Old Co. changed its fictional logo.';
const FAILED='The page https://garden.example.invalid/pricing could not be read: it answered with an error.';

const workspace=t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-research-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 return {root,store,query:new QueryService(store)};
};
const put=(root,file,text)=>{const full=path.join(root,file);fs.mkdirSync(path.dirname(full),{recursive:true});fs.writeFileSync(full,text);};
const requirements=status=>'---\nname: garden\nstatus: '+status+'\nevery_days: 7\nretry_days: 1\ntime_zone: UTC\n---\n\n# Question\nFictional question.\n';
const record=(id,priority,state,text,source)=>'- id: '+id+'\n  priority: '+priority+'\n  state: '+state+'\n  first_seen: 2026-12-01\n  last_checked: 2026-12-08\n  source: '+source+'\n  text: '+text+'\n';
const FINDINGS='# Findings\n\n'+[
 record('F-1','urgent','open',URGENT,'https://garden.example.invalid/news/free-plan'),
 record('F-2','useful','open',USEFUL,'https://soil.example.invalid/shipping'),
 record('F-3','background','open',BACKGROUND,'https://rain.example.invalid/blog'),
 record('F-4','urgent','resolved',RESOLVED,'https://old.example.invalid/logo'),
 record('failed-check-1','background','open',FAILED,'https://garden.example.invalid/pricing'),
].join('\n');
function watches(root,{findings=FINDINGS}={}){
 put(root,'watch/garden/requirements.md',requirements('active'));put(root,'watch/garden/findings.md',findings);
 put(root,'watch/paused/requirements.md',requirements('paused').replace('garden','paused'));
 put(root,'watch/paused/findings.md',record('P-1','urgent','open','Fictional Paused Co. announced a fictional price.','https://paused.example.invalid/x'));
}

// A stand-in AI that writes the health line only and passes every check.
const ai=()=>{
 const writes=[];
 const provider=async input=>{
  if(input.kind==='brief-verification'||input.kind==='brief-delivery-verification')return pass;
  if(input.kind!=='morning-brief')return HEALTH;
  writes.push(input);
  return JSON.stringify({main:[],world:[],day:[{text:HEALTH,cites:['health']}],triage:[],more:0});
 };
 return {provider,writes};
};
const brief=async(env,day,{provider=null,withoutAI=null}={})=>{
 const now=new Date(day+'T06:00:00Z');
 const result=await briefing({kind:'morning-brief',id:'brief-research-'+day+(withoutAI?'-plain':''),...(withoutAI?{withoutAI:{kind:'no-ai'}}:{})},{store:env.store,query:env.query,provider:withoutAI?null:provider,now});
 return {result,text:result.brief_day?sentBrief(env.root,result.brief_day)?.text||'':''};
};
const said=text=>text.split('\n').filter(line=>/your watch|your research watch/i.test(line)&&/garden|paused/.test(line));

test('an urgent finding and a failed source reach the brief once, with their links; the rest waits or stays out',async t=>{
 const env=workspace(t),ai1=ai();watches(env.root);
 const one=await brief(env,'2026-12-09',ai1);
 assert.equal(one.result.brief_day,'2026-12-09');
 const lines=said(one.text);
 assert.equal(lines.length,2,one.text);
 assert.equal(lines[0],'Urgent, from your watch garden: '+URGENT+' https://garden.example.invalid/news/free-plan','urgent first, one plain sentence and its link');
 assert.match(lines[1],/^Your watch garden could not read a source: .*could not be read.* https:\/\/garden\.example\.invalid\/pricing$/,'a source that could not be read is said so');
 assert.ok(!lines[1].includes('https://garden.example.invalid/pricing could'),'the address inside the text is not left in it');
 for(const left of [USEFUL,BACKGROUND,RESOLVED,'Paused Co.'])assert.ok(!one.text.includes(left),'not told: '+left);
 // The next morning the useful one comes, and nothing told is said again.
 const two=await brief(env,'2026-12-10',ai1);
 assert.deepEqual(said(two.text),['New from your watch garden: '+USEFUL+' https://soil.example.invalid/shipping']);
 // A morning with nothing new says nothing.
 const three=await brief(env,'2026-12-11',ai1);
 assert.deepEqual(said(three.text),[]);assert.ok(!/garden|Soil|Rain/.test(three.text),three.text);
 // What was told is kept on this computer, so a restart (a new reading of the files) does not tell it again.
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-11'}),[]);
 assert.ok(fs.existsSync(toldFile(env.root)));
});

test('a second brief on the same day does not tell it again or tell more, and a changed finding is told again',async t=>{
 const env=workspace(t),ai1=ai();watches(env.root);
 const one=await brief(env,'2026-12-09',ai1);
 assert.equal(said(one.text).length,2);
 // The brief is written again the same day (asked for, or the first was lost): the two told are not repeated, and the useful one waits for tomorrow.
 const again=await brief(env,'2026-12-09',ai1);
 assert.ok(again.result.brief_day);assert.deepEqual(said(again.text),[],again.text);
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}),[]);
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-10'}).map(f=>f.id),['F-2']);
 // The urgent finding's words change (and last_checked moves on, which alone changes nothing).
 put(env.root,'watch/garden/findings.md',FINDINGS.replace(URGENT,'Fictional Garden Co. moved its free plan end to 1 March.').replace(/last_checked: 2026-12-08/g,'last_checked: 2026-12-12'));
 const next=await brief(env,'2026-12-12',ai1);
 assert.ok(said(next.text).some(line=>line.includes('moved its free plan end to 1 March')),next.text);
 assert.ok(!said(next.text).some(line=>line.includes('could not read')),'the unchanged ones stay told');
});

test('the same findings reach a brief written without an AI',async t=>{
 const env=workspace(t);watches(env.root);
 const plain=await brief(env,'2026-12-09',{withoutAI:true});
 assert.ok(plain.result.brief_day,'a brief went out');
 const lines=said(plain.text);
 assert.equal(lines.length,2,plain.text);
 assert.ok(lines[0].startsWith('Urgent, from your watch garden: '+URGENT+' https://garden.example.invalid/news/free-plan'));
 assert.ok(lines[1].startsWith('Your watch garden could not read a source'));
 assert.ok(!plain.text.includes(USEFUL)&&!plain.text.includes('Paused Co.'));
});

test('a watch with no findings, no active watch or no watch folder adds nothing and breaks nothing',async t=>{
 const env=workspace(t);
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}),[]);
 put(env.root,'watch/empty/requirements.md',requirements('active'));
 put(env.root,'watch/nostatus/requirements.md','# Question\nNo front matter.\n');put(env.root,'watch/nostatus/findings.md',record('X-1','urgent','open','Fictional X.','https://x.example.invalid'));
 const one=await brief(env,'2026-12-09',ai());
 assert.deepEqual(said(one.text),[]);assert.ok(one.result.brief_day);
});

test('the weekly reminder: an urgent finding that stays open is told again as still open, once a week',async t=>{
 const env=workspace(t);watches(env.root);
 const first=findingsForBrief(env.root,{today:'2026-12-09'});
 markFindingsTold(env.root,first,'2026-12-09');
 markFindingsTold(env.root,findingsForBrief(env.root,{today:'2026-12-10'}),'2026-12-10');
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-15'}),[],'six days: quiet');
 const week=findingsForBrief(env.root,{today:'2026-12-16'});
 assert.deepEqual(week.map(f=>f.mode),['still-open','unread']);
 assert.equal(findingLine(week[0],'en'),'Still open, from your watch garden: '+URGENT+' https://garden.example.invalid/news/free-plan');
 assert.ok(!week.some(f=>f.id==='F-2'),'a useful finding is not repeated');
 markFindingsTold(env.root,week,'2026-12-16');
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-17'}),[]);
});

test('text and links of a finding are plain: markup, scripts and other addresses are not carried into the brief',async t=>{
 const env=workspace(t);
 put(env.root,'watch/garden/requirements.md',requirements('active'));
 put(env.root,'watch/garden/findings.md',[
  record('A','urgent','open','Fictional **bold** claim <script>alert(1)</script> with [a link](https://inside.example.invalid/a) and\u202e hidden text.','javascript:alert(1)'),
  record('B','urgent','open','Fictional text from a file path.','/etc/passwd'),
  record('C','useful','open','Fictional text with a source address.','see https://ok.example.invalid/c, and more'),
 ].join('\n'));
 const found=findingsForBrief(env.root,{today:'2026-12-09'});
 const byId=Object.fromEntries(found.map(f=>[f.id,f]));
 assert.equal(byId.A.link,'https://inside.example.invalid/a','a link in the text is the fallback, and only an http(s) one');
 assert.ok(!/<|>|\*|\u202e/.test(byId.A.text),byId.A.text);
 assert.equal(byId.B.link,null);
 assert.equal(findingLine(byId.B,'en'),'Urgent, from your watch garden: Fictional text from a file path.');
 const only=openFindings(env.root).find(f=>f.id==='C');assert.equal(only.link,'https://ok.example.invalid/c');
});

test('a useful finding from months before the brief read these files is no news; an urgent one that is still open is',t=>{
 const env=workspace(t),aged=(id,priority,day)=>record(id,priority,'open','Fictional '+id+'.','https://'+id+'.example.invalid').replace('2026-12-01',day);
 watches(env.root,{findings:[aged('old-useful','useful','2026-08-01'),aged('old-urgent','urgent','2026-08-01'),aged('new-useful','useful','2026-11-30'),aged('no-day','useful','some time ago')].join('\n')});
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}).map(f=>f.id),['old-urgent','new-useful']);
 markFindingsTold(env.root,findingsForBrief(env.root,{today:'2026-12-09'}),'2026-12-09');
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-10'}).map(f=>f.id),['no-day'],'one without a readable day counts as new, once');
});

test('the findings file is read in whatever form the AI wrote it',()=>{
 const records=[
  ['bullets with bold keys','- **id**: F-1\n- **priority**: urgent\n- **state**: open\n- **source**: https://a.example.invalid\n- **text**: Fictional one.\n'],
  ['a heading per finding','## F-1: Fictional one.\n\n- priority: urgent\n- state: open\n- source: [site](https://a.example.invalid)\n'],
  ['a table','| id | priority | state | first_seen | source | text |\n|----|----|----|----|----|----|\n| F-1 | urgent | open | 2026-12-01 | https://a.example.invalid | Fictional one. |\n'],
  ['a fenced list','```yaml\n- id: F-1\n  priority: urgent\n  state: open\n  source: https://a.example.invalid\n  text: Fictional one.\n```\n'],
  ['plain lines, other order, other case','id: F-1\nState: Open\nPriority: URGENT\nClaim: Fictional one.\nSources: https://a.example.invalid\n'],
 ];
 for(const [name,markdown] of records){
  const [first]=parseFindings(markdown);
  assert.ok(first,name);assert.equal(first.id,'F-1',name);assert.equal(first.priority,'urgent',name);assert.equal(first.state,'open',name);
  assert.equal(first.text,'Fictional one.',name);assert.match(first.source,/https:\/\/a\.example\.invalid/,name);
 }
 // Several records, one field missing in one of them.
 const several=parseFindings(record('A','urgent','open','One.','https://a.example.invalid')+'\n- id: B\n  priority: useful\n  text: No state here.\n\n'+record('C','useful','open','Three.','https://c.example.invalid'));
 assert.deepEqual(several.map(r=>[r.id,r.state]),[['A','open'],['B',''],['C','open']]);
});

test('damaged, huge, linked and missing files never hold the brief up',async t=>{
 const env=workspace(t);
 put(env.root,'watch/garden/requirements.md',requirements('active'));
 // Garbage and a record without an id, a priority or a state are skipped; a good one beside them still counts.
 put(env.root,'watch/garden/findings.md','\u0000\u0001 not a list at all |||| ::: ---\n- id:\n  priority: urgent\n  state: open\n  text: no id.\n- id: G\n  priority: soon\n  state: open\n  text: wrong priority.\n'+record('OK','urgent','open','Fictional good one.','https://ok.example.invalid/'));
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}).map(f=>f.id),['OK']);
 // A huge file is cut, not read whole, and costs at most the records past the cut.
 put(env.root,'watch/garden/findings.md',record('FIRST','urgent','open','Fictional first.','https://first.example.invalid/')+'\n'+'x'.repeat(MAX_BYTES*3)+'\n'+record('LAST','urgent','open','Fictional last.','https://last.example.invalid/'));
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}).map(f=>f.id),['FIRST']);
 // Thousands of records are bounded.
 put(env.root,'watch/garden/findings.md',Array.from({length:3000},(_,k)=>record('R'+k,'useful','open','Fictional '+k+'.','https://r.example.invalid/'+k)).join('\n'));
 assert.ok(parseFindings(fs.readFileSync(path.join(env.root,'watch/garden/findings.md'),'utf8')).length<=200);
 assert.equal(findingsForBrief(env.root,{today:'2026-12-09'}).length,2);
 // A findings file that is a folder, or missing, or a requirements file that is a folder.
 fs.rmSync(path.join(env.root,'watch/garden/findings.md'));fs.mkdirSync(path.join(env.root,'watch/garden/findings.md'));
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}),[]);
 fs.rmSync(path.join(env.root,'watch/garden/findings.md'),{recursive:true});
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}),[]);
 // A damaged told file is no memory, not a failure.
 put(env.root,'watch/garden/findings.md',record('OK','urgent','open','Fictional good one.','https://ok.example.invalid/'));
 put(env.root,'.godspeed/brief-watch/told.json','{not json');
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}).map(f=>f.id),['OK']);
 // And the brief itself still goes out.
 const one=await brief(env,'2026-12-09',ai());assert.ok(one.result.brief_day);assert.ok(one.text.includes('Fictional good one.'));
});

test('a link out of the mission control is never followed',async t=>{
 const env=workspace(t),outside=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-research-outside-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true,maxRetries:5}));
 put(outside,'findings.md',record('OUT','urgent','open','Fictional secret outside.','https://out.example.invalid/'));
 put(outside,'requirements.md',requirements('active'));
 fs.mkdirSync(path.join(env.root,'watch/linked'),{recursive:true});
 try{
  fs.symlinkSync(path.join(outside,'findings.md'),path.join(env.root,'watch/linked/findings.md'));
  fs.symlinkSync(path.join(outside,'requirements.md'),path.join(env.root,'watch/linked/requirements.md'));
  fs.symlinkSync(outside,path.join(env.root,'watch/folder'),'dir');
 }catch(error){if(error.code==='EPERM'||error.code==='EACCES')return t.skip('this account cannot make links');throw error;}
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}),[]);
 // The whole watch folder as a link out is not read either.
 fs.rmSync(path.join(env.root,'watch'),{recursive:true});
 fs.symlinkSync(outside,path.join(env.root,'watch'),'dir');
 put(outside,'inner/requirements.md',requirements('active'));put(outside,'inner/findings.md',record('IN','urgent','open','Fictional inside the link.','https://in.example.invalid/'));
 assert.deepEqual(findingsForBrief(env.root,{today:'2026-12-09'}),[]);
});
