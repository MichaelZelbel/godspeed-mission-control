import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {QueryService} from '../core/query.mjs';

// "Today's brief" in Telegram (9 November 2026): the gateway answers it with the briefing the
// notebook saved today, before the model (assistant-files/godspeed-reply/todays_brief.py), through
// `godspeed-brief --saved`, which only reads.
const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const here=path.dirname(fileURLToPath(import.meta.url));

test("godspeed-reply: today's brief in Telegram is the saved briefing, before the model",()=>{
 const result=spawnSync(python,[path.join(here,'todays-brief.test.py'),'-v'],{encoding:'utf8',timeout:120000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(result.status,0,(result.stdout||'')+(result.stderr||'')+(result.error?.message||''));
});

test('morning-brief.mjs --saved prints the saved briefing and never writes one',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-saved-brief-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new Store(root,{device:machineDevice(root).id});
 const script=fileURLToPath(new URL('../scripts/morning-brief.mjs',import.meta.url));
 const run=()=>spawnSync(process.execPath,[script,'--saved','--godspeed',root],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root}});
 const notes=()=>new QueryService(new Store(root,{device:machineDevice(root).id})).rows('notes').length;
 const before=notes(),empty=run();
 assert.equal(empty.status,0,empty.stderr);assert.equal(empty.stdout,'','nothing saved today, nothing printed');
 assert.equal(notes(),before,'and nothing written');
 store.save('notes',{title:'Your morning briefing',content:'The fictional garden needs water today.',source_app:'morning-brief',brief_day:new Date().toISOString().slice(0,10)});
 const saved=run();
 assert.equal(saved.status,0,saved.stderr);assert.equal(saved.stdout,'The fictional garden needs water today.\n');
});

// "Today's brief?" is understood in all 13 brief languages (2.0.0-beta.44, #1492); the Python reader of
// the Telegram gateway runs the same cases in todays-brief.test.py.
test('a request for today\'s brief is recognised in each of the 13 languages, an ordinary sentence is not',async()=>{
 const {briefRequestLanguage,asksForTodaysBrief}=await import('../core/briefing.mjs');
 const cases=JSON.parse(fs.readFileSync(new URL('./brief-request-cases.json',import.meta.url),'utf8'));
 assert.equal(Object.keys(cases.yes).length,13);
 for(const [language,texts] of Object.entries(cases.yes))for(const text of texts){
  const found=briefRequestLanguage(text);
  assert.ok(found,language+': '+text);
  if(!['en','de'].includes(found))assert.equal(found,language,text);
 }
 for(const text of cases.no)assert.equal(asksForTodaysBrief(text),false,text);
});

// What the brief tells the person to type, the chat knows (2.0.0-beta.44, ticket 39, #1529). Many lines of the
// words table end with "ask me for today's brief", each language in its own words; until this ticket the chat of
// most languages did not know those words, so the person did what the brief said and was ignored. The words are
// read from the table itself (chat.todays-brief, and the sentence around it in chat.ask-for-todays-brief), never
// from a list kept here, so a line that tells people to type something the chat does not know fails this test,
// in the notebook's reader (briefing.mjs) and in the Telegram gateway's (todays_brief.py).
const USUAL_FRAMES={en:['show me {p}','{p} please'],es:['muéstrame {p}','¿me puedes mostrar {p}?'],pt:['me mostre {p}','{p} por favor'],
 fr:['montre-moi {p}',"{p} s'il te plaît"],de:['zeig mir {p}','{p} bitte'],it:['mostrami {p}','{p} per favore'],nl:['laat me {p} zien','{p} alsjeblieft'],
 hi:['मुझे {p} दिखाओ','{p} फिर से'],ja:['{p}を見せて','{p}を頼む'],ko:['{p} 보여줘','{p}을 다시 보여주세요'],id:['tolong kirim {p}','minta {p}'],
 tr:['bana {p} göster','{p} tekrar göster'],ar:['أرني {p} من فضلك','{p} مرة أخرى']};
const LATIN=['en','es','pt','fr','de','it','nl','id','tr'];
const withoutAccents=text=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').normalize('NFC');
const pythonReader=input=>{
 const code='import importlib.util,json,sys\nspec=importlib.util.spec_from_file_location("todays_brief",sys.argv[1])\nm=importlib.util.module_from_spec(spec)\nspec.loader.exec_module(m)\n'
  +'data=json.loads(sys.stdin.read())\nprint(json.dumps({"asks":[m.asks_for_brief(t) for t in data["asks"]],"fold":[m._fold(t) for t in data["fold"]]}))';
 const done=spawnSync(python,['-c',code,path.join(here,'..','assistant-files','godspeed-reply','todays_brief.py')],{input:JSON.stringify(input),encoding:'utf8',timeout:60000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(done.status,0,(done.stdout||'')+(done.stderr||'')+(done.error?.message||''));
 return JSON.parse(done.stdout);
};
test('what a line of the brief tells the person to type to see today\'s brief, the chat knows, in all 13 languages and in both readers',async()=>{
 const {briefRequestLanguage,foldBriefRequest}=await import('../core/briefing.mjs');
 const {wordTable,WORD_KEYS}=await import('../core/brief-words.mjs');
 const phrase=wordTable['chat.todays-brief'],sentence=wordTable['chat.ask-for-todays-brief'];
 assert.ok(phrase&&sentence,'the words table names what its lines tell the person to type');
 // The lines that tell the person to ask for today's brief, found by their English; an English line that asks for
 // the brief in other words would escape the check, so there is none.
 const own=key=>key==='chat.todays-brief'||key==='chat.ask-for-todays-brief';
 const lower=text=>text.toLowerCase();
 const telling=WORD_KEYS.filter(key=>!own(key)&&lower(wordTable[key].en).includes(lower(sentence.en)));
 assert.ok(telling.length>=10,telling.join(', '));
 for(const key of WORD_KEYS.filter(key=>!own(key)))if(/\bask\b[^.;:?!]*\bbrief/i.test(wordTable[key].en))assert.ok(telling.includes(key),key+' asks for the brief in other words than '+sentence.en);
 const texts=[],expected=[];
 for(const language of Object.keys(USUAL_FRAMES)){
  const p=phrase[language],s=sentence[language];
  assert.ok(lower(s).includes(lower(p)),language+': "'+s+'" holds "'+p+'"');
  for(const key of telling)assert.ok(lower(wordTable[key][language]).includes(lower(s)),key+' '+language+' tells the person to type "'+s+'": '+wordTable[key][language]);
  const typed=[p,s,s[0].toUpperCase()+s.slice(1)+'.',p+'?',...USUAL_FRAMES[language].map(frame=>frame.replace('{p}',p))];
  if(LATIN.includes(language))typed.push(withoutAccents(p),withoutAccents(s));
  for(const text of new Set(typed)){texts.push(text);expected.push(language);}
 }
 for(const [i,text] of texts.entries())assert.equal(briefRequestLanguage(text),expected[i],expected[i]+': '+text);
 // Accents fold on Latin letters only: Devanagari, Japanese and Korean keep every mark, Arabic folds as before.
 const fold=[['मुझसे आज की ब्रीफ़िंग माँगें','मुझसे आज की ब्रीफ़िंग माँगें'.normalize('NFC')],['今日のブリーフィングを頼んでください','今日のブリーフィングを頼んでください'],
  ['오늘의 브리핑을 요청해 주세요','오늘의 브리핑을 요청해 주세요'],['أرني الإحاطة مرةً أخرى','ارني الاحاطة مرة اخرى'],["mañana dov'è özet für İstanbul","manana dov'e ozet fur Istanbul"],
  ['re\u0301sume\u0301 du matin','resume du matin']];
 for(const [text,folded] of fold)assert.equal(foldBriefRequest(text),folded,text);
 const fromPython=pythonReader({asks:texts,fold:fold.map(([text])=>text)});
 assert.deepEqual(texts.filter((text,i)=>fromPython.asks[i]!==true),[],'the Telegram gateway knows them too');
 assert.deepEqual(fromPython.fold,fold.map(([,folded])=>folded),'both readers fold alike');
});
