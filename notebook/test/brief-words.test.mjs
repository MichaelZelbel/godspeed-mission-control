// THE BRIEF IN 13 LANGUAGES (release 2.0.0-beta.44, ticket 05). The brief knew English and German; it now
// writes its own lines, its days and its labels in 13 languages, from one table (core/brief-words.json).
// Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {LANGUAGES,briefLanguage,setBriefLanguage,dayInWords,dayAndMonth,calendar,weekdayOf,weekdayErrors,languageErrors} from '../core/brief-language.mjs';
import {words,briefLimit,wordTable,WORD_KEYS,titleInSentence} from '../core/brief-words.mjs';
import {finishedLine,isNextLine,hasNextLine,nextLineError} from '../core/briefing-done.mjs';
import {ensureAgeLabels} from '../core/briefing-news.mjs';
import {remind} from '../core/deadline-reminders.mjs';
import {sentNote,sentNotes} from './sent-brief.mjs';

const CODES=['en','es','pt','fr','de','it','nl','hi','ja','ko','id','tr','ar'];
const TUESDAY={en:'Tuesday',es:'martes',pt:'terça-feira',fr:'mardi',de:'Dienstag',it:'martedì',nl:'dinsdag',hi:'मंगलवार',ja:'火曜日',ko:'화요일',id:'Selasa',tr:'Salı',ar:'الثلاثاء'};
const MONDAY={en:'Monday',es:'lunes',pt:'segunda-feira',fr:'lundi',de:'Montag',it:'lunedì',nl:'maandag',hi:'सोमवार',ja:'月曜日',ko:'월요일',id:'Senin',tr:'Pazartesi',ar:'الاثنين'};
const now=new Date('2026-12-08T07:00:00Z'),today='2026-12-08';
function workspace(t,language){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-words-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC',...(language?{language}:{})});
 return {root,store,query:new QueryService(store)};
}
const placeholders=text=>[...text.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort().join(',');

test('the table has every key in all 13 languages, with the same placeholders and no em dash', () => {
 assert.deepEqual(Object.keys(LANGUAGES),CODES);
 assert.ok(WORD_KEYS.length>=30);
 for(const key of WORD_KEYS){
  assert.deepEqual(Object.keys(wordTable[key]).sort(),[...CODES].sort(),key+' has all 13 languages and no other');
  for(const code of CODES){
   const phrase=wordTable[key][code];
   assert.equal(typeof phrase,'string',key+' '+code);assert.ok(phrase.trim(),key+' '+code+' is empty');
   assert.ok(!/[—–]/.test(phrase),key+' '+code+' has a dash');
   assert.equal(placeholders(phrase),placeholders(wordTable[key].en),key+' '+code+' changes the placeholders');
  }
 }
 for(const key of ['next.label','label.what-happened','label.what-it-means','label.options','label.cost','label.risk','label.recommendation','label.sources','label.quiet','label.reply-hint','label.more','closing.read','closing.not-read','chat.no-brief-yet','news.age','done.finished','date.due','date.overdue','date.target','likelihood.1','likelihood.2','likelihood.3','likelihood.4','likelihood.5'])assert.ok(WORD_KEYS.includes(key),key);
 assert.equal(words('de','label.sources'),'Quellen');assert.equal(words('xx','label.sources'),'Sources','English for a language the table lacks');
 assert.equal(words('de','label.more',{n:3}),'Hier nicht gezeigt: noch 3 von heute; frag mich, dann erzähle ich es dir.');assert.equal(words('en','nothing.here'),null);
});

test('briefLanguage returns each of the 13 codes and English for anything else; setBriefLanguage refuses what is not one of them', t => {
 for(const code of CODES){const {store}=workspace(t,code);assert.equal(briefLanguage(store),code);}
 assert.equal(briefLanguage(workspace(t,'zh').store),'en');assert.equal(briefLanguage(workspace(t).store),'en');
 const {store}=workspace(t);
 assert.throws(()=>setBriefLanguage(store,'zh'),/cannot be written in "zh"/);assert.equal(briefLanguage(store),'en');
 assert.equal(setBriefLanguage(store,'JA'),'ja');assert.equal(briefLanguage(store),'ja');assert.equal(store.get('settings','installation').timezone,'UTC','the other settings stay');
});

test('days are right in all 13 languages, and English and German read exactly as before', () => {
 assert.equal(dayInWords('2026-12-08','de'),'Dienstag, 8. Dezember');assert.equal(dayInWords('2026-12-08','en'),'Tuesday 8 December');
 assert.equal(dayInWords('2027-01-05','de',{year:true}),'Dienstag, 5. Januar 2027');assert.equal(dayInWords('2027-01-05','en',{year:true}),'Tuesday 5 January 2027');
 assert.equal(dayInWords('2026-12-08','ja'),'12月8日(火)');assert.equal(dayInWords('2026-12-08','es'),'martes, 8 de diciembre');
 for(const code of CODES){
  assert.equal(weekdayOf('2026-12-08',code),TUESDAY[code],code);
  assert.ok(dayInWords('2026-12-08',code).includes(code==='ja'?'火':TUESDAY[code]),code+': '+dayInWords('2026-12-08',code));
  assert.ok(/\d/.test(dayInWords('2026-12-08',code))&&!/[٠-٩०-९]/.test(dayInWords('2026-12-08',code)),code+' uses Latin digits');
  const entry=calendar(today,code).find(d=>d.date===today);assert.deepEqual(entry,{date:today,weekday:TUESDAY[code],relation:'today'},code);
  assert.equal(calendar(today,code).length,22);
 }
 assert.equal(calendar(today,'de').find(d=>d.date==='2026-12-07').weekday,'Montag');
});

test('a wrong weekday is found in every language, and a right one never is', () => {
 for(const code of CODES){
  const right=dayInWords('2026-12-08',code),wrong=code==='ja'?'12月8日(月)':code==='ko'?'12월 8일 '+MONDAY.ko:right.replace(TUESDAY[code],MONDAY[code]);
  assert.deepEqual(weekdayErrors('Fictional sentence. '+right+' is the day.',today,code),[],code+' right: '+right);
  const found=weekdayErrors('Fictional sentence. '+wrong+' is the day.',today,code);
  assert.equal(found.length,1,code+' wrong: '+wrong);assert.equal(found[0].date,'2026-12-08');assert.equal(found[0].weekday,TUESDAY[code]);
 }
 assert.equal(weekdayErrors('Montag, 8. Dezember ist der Termin.',today,'de')[0].weekday,'Dienstag');
 assert.equal(weekdayErrors('Nos vemos el lunes 8 de diciembre.',today,'es')[0].weekday,'martes');
 assert.equal(weekdayErrors('会議は12月8日(月)です。',today,'ja')[0].weekday,'火曜日');
 assert.equal(weekdayErrors('회의는 12월 8일 월요일입니다.',today,'ko')[0].weekday,'화요일');
 assert.deepEqual(weekdayErrors('martes 8 de diciembre',today,'es'),[]);
 assert.deepEqual(weekdayErrors('12月8日(火)',today,'ja'),[]);
 // A month is not a weekday: "12月" holds the same character as "月曜日".
 assert.deepEqual(weekdayErrors('今年の12月は忙しいです。',today,'ja'),[]);
});

test('a program-written line is in the brief\'s language: the "Next:" fallback, the finished work, the date line and the age label', async t => {
 // The fallback "Next:" line of a German brief and of a Japanese one.
 for(const [code,label,sentence] of [['de','Als Nächstes:','Bitte Godspeed, an Fiktiver Garten zu arbeiten'],['ja','次にやること:','Godspeedに「Fiktiver Garten」に取り組んでもらい']]){
  const {store,query}=workspace(t,code);store.save('goals',{title:'Fiktiver Garten',status:'adopted'});
  const provider=async input=>input.kind==='brief-verification'?{passed:false,reason:'The fictional draft is not useful.',rejection_scope:'non-source',rejected_source_ids:[]}:'A fictional draft the reader refuses.';
  const result=await briefing({id:'brief-words-'+code},{store,query,provider,now}),content=sentNote(store,result).content;
  assert.equal(result.fallback,true,code);
  const next=content.split('\n').filter(l=>l.startsWith(label));
  assert.equal(next.length,1,code+': '+content);assert.ok(next[0].includes(sentence),code+': '+next[0]);assert.doesNotMatch(content,/^Next:/m,code);
  assert.match(content,code==='de'?/Eines deiner gespeicherten Ziele ist Fiktiver Garten\./:/保存されている目標の1つは「Fiktiver Garten」です。/);
 }
 // The finished-work line.
 assert.equal(finishedLine(['Plant the fictional bed'],'en'),'Finished and checked: Plant the fictional bed.');
 assert.equal(finishedLine(['Das fiktive Beet'],'de'),'Fertig und geprüft: Das fiktive Beet.');
 assert.equal(finishedLine(['架空の花壇を作る'],'ja'),'完了して確認済み: 架空の花壇を作る。');
 assert.equal(finishedLine([],'de'),null);
 // The three date-line forms, in German and in Japanese.
 const lineIn=(language,due)=>{const {store,query}=workspace(t,language);store.save('deadlines',{title:'Fiction',status:'open',due_at:due});return remind({},{store,query},now.getTime()).lines[0];};
 assert.equal(lineIn('de','2026-12-08T17:00:00Z'),'Fiction: fällig am Dienstag, 8. Dezember.');
 assert.equal(lineIn('de','2026-12-07T12:00:00Z'),'Fiction: war fällig am Montag, 7. Dezember.');
 assert.equal(lineIn('ja','2026-12-08T17:00:00Z'),'Fiction: 期限は12月8日(火)です。');
 assert.equal(lineIn('ja','2026-12-07T12:00:00Z'),'Fiction: 期限は12月7日(月)でした。');
 assert.equal(lineIn('en','2026-12-08T17:00:00Z'),'Fiction: due Tuesday 8 December.');
 {const {store,query}=workspace(t,'de');store.save('deadlines',{title:'Fiction',status:'open',target_at:'2026-12-07T08:00:00Z'});assert.equal(remind({},{store,query},now.getTime()).lines[0],'Fiction: der Tag, den du dir vorgenommen hattest, war Montag, 7. Dezember.');}
 // The age of an older news item.
 const text='Eine fiktive Meldung\nhttps://example.com/a',items=[{link:'https://example.com/a',published:'2026-12-04'}];
 assert.match(ensureAgeLabels(text,items,'','de'),/a Das ist vom 4\. Dezember\.$/);
 assert.match(ensureAgeLabels(text,items,'','ja'),/a 12月4日のものです。$/);
 assert.match(ensureAgeLabels(text,items,'','en'),/a It is from 4 December\.$/);
 assert.equal(ensureAgeLabels('Meldung vom 4 de diciembre\nhttps://example.com/a',items,'','es'),'Meldung vom 4 de diciembre\nhttps://example.com/a','a date already told is not told again');
});

test('a "Next:" line is known by its language\'s label and by the English one; the verb check judges English only', () => {
 assert.ok(isNextLine('Als Nächstes: tu es','de'));assert.ok(isNextLine('Next: tu es','de'));assert.ok(!isNextLine('Als Nächstes: tu es','en'));
 assert.ok(isNextLine('**次にやること：** 手紙を出す','ja'));assert.ok(isNextLine('À faire : appeler','fr'));assert.ok(!isNextLine('Siguiente: llamar','de'));
 assert.ok(hasNextLine('Hallo\n\nSiguiente: llamar','es'));assert.ok(!hasNextLine('Hallo','es'));
 assert.ok(nextLineError('Next: nothing at all.','en'));assert.equal(nextLineError('Als Nächstes: Brief.','de'),null);assert.equal(nextLineError('Next: nothing at all.','ja'),null);
});

test('the language check flags a sentence that is clearly English or German, and never one it cannot judge', () => {
 assert.equal(languageErrors('Hoy caminaste 9.500 pasos. The invoice is not paid and you have to check it today.','es').length,1);
 assert.equal(languageErrors('Heute ist die Rechnung nicht bezahlt und ich habe sie auch noch nicht gesehen.','fr').length,1);
 assert.equal(languageErrors('今日は9,500歩歩きました。The invoice is not paid and you have to check this today.','ja').length,1);
 for(const [code,sentence] of [['es','Hoy caminaste 9.500 pasos y dormiste bien.'],['nl','Dit is niet van u, of was het toch van de buren, en is het klaar?'],['id','Hari ini kamu berjalan 9.500 langkah dan tidur dengan baik.'],['tr','Bugün 9.500 adım yürüdün ve iyi uyudun.'],['ar','مشيت اليوم ٩٥٠٠ خطوة ونمت جيدا.'],['hi','आज आपने 9,500 कदम चले।'],['fr','Tu as marché 9 500 pas hier, c\'est très bien.'],['ko','어제 9,500보를 걸었습니다.'],['it','Ieri hai camminato per 9.500 passi.']])assert.deepEqual(languageErrors(sentence,code),[],code);
 // Names, quotes and links still do not count.
 assert.deepEqual(languageErrors('Lee "the invoice is not paid and you have to check it" en https://example.com/the/and/not.','es'),[]);
 assert.equal(languageErrors('Next: file the Antrag auf Verlängerung des Ausweises.','en').length,0);
});

test('the length limit counts characters for Japanese and words for every other language', () => {
 assert.deepEqual(briefLimit('ja'),{chars:2400});
 for(const code of CODES.filter(c=>c!=='ja'))assert.deepEqual(briefLimit(code),{words:1200},code);
 assert.deepEqual(briefLimit('fr'),{words:1200});
});

test('review fixes: Hindi and Arabic sentences end where they end, Korean date lines are grammatical, the fallback\'s due and health sentences are in the language', async t => {
 const {cutSentences}=await import('../core/brief-language.mjs');
 const hindi='आज आपने 9,500 कदम चले। The invoice is not paid and you have to check this today। कल आपने अच्छी नींद ली।';
 const errors=languageErrors(hindi,'hi');assert.equal(errors.length,1);assert.ok(errors[0].sentence.startsWith('The invoice'),errors[0].sentence);
 assert.equal(cutSentences(hindi,errors.map(e=>e.sentence)).text,'आज आपने 9,500 कदम चले। कल आपने अच्छी नींद ली।');
 assert.equal(words('ko','date.overdue',{title:'T',day:dayInWords('2026-12-07','ko')}),'T: 기한은 12월 7일 월요일이었습니다.');
 for(const [code,due,nothing] of [['de','Fiktive Frist ist fällig am Freitag, 11. Dezember.','Nichts in deinen Gesundheitsdaten braucht heute deine Aufmerksamkeit.'],['ja','Fiktive Fristの期限は12月11日(金)です。','今日、健康の記録で対応が必要なことはありません。']]){
  const {store,query}=workspace(t,code);store.save('deadlines',{title:'Fiktive Frist',status:'open',due_at:'2026-12-11T12:00:00Z'});
  const provider=async input=>input.kind==='brief-verification'?{passed:false,reason:'no',rejection_scope:'non-source',rejected_source_ids:[]}:'x';
  const content=sentNote(store,await briefing({id:'brief-words-fix-'+code},{store,query,provider,now})).content;
  assert.ok(content.includes(due),code+': '+content);assert.ok(content.includes(words(code,'health.no-fresh')),code+': '+content);assert.doesNotMatch(content,/is due on|There are no fresh/);
  assert.equal(words(code,'health.nothing-needs-you'),nothing);
 }
});

// #1533: scenario 24's English brief read "One of your saved goals is Follow the news about personal AI
// and VRChat.." and "Next: Ask Godspeed to work on Follow the news about personal AI and VRChat. and show
// you one concrete result today." People type a goal as a sentence; the program's line around it is a
// statement, so the title's own closing mark goes, whichever it is, and the title as saved stays.
test('a title that ends in a sentence mark is put in the program\'s sentence without it, and the saved title is not changed', async t => {
 const goal='Follow the news about personal AI and VRChat.';
 const saved=words('en','goal.saved',{title:goal}),next=words('en','next.work-on-goal',{title:goal});
 assert.equal(saved,'One of your saved goals is Follow the news about personal AI and VRChat.');
 assert.equal(next,'Ask Godspeed to work on Follow the news about personal AI and VRChat and show you one concrete result today.');
 for(const line of [saved,next]){assert.equal(line.split('.').length-1,1,'one full stop: '+line);assert.ok(line.endsWith('.'),line);}
 // Every closing mark the ticket names, alone and in a run, and nothing else.
 for(const mark of ['.','!','?','\u3002','\uff01','\uff1f','\u0964','\u061f','?!','...'])assert.equal(titleInSentence('Fictional goal'+mark),'Fictional goal',JSON.stringify(mark));
 assert.equal(titleInSentence('  Fictional goal.  '),'Fictional goal');
 assert.equal(titleInSentence('Read "Fiction"'),'Read "Fiction"','a quote mark is not a sentence mark');
 assert.equal(titleInSentence('Mr. Fiction plans a trip'),'Mr. Fiction plans a trip','a mark inside the title stays');
 assert.equal(titleInSentence('?'),'?','a title of marks alone stays as it is');
 // Every key with {title}, in all 13 languages: where the phrase goes on after the title, the line reads as it does for
 // the title without its mark; where the title ends the phrase, its own mark ends the line, as before.
 const keys=WORD_KEYS.filter(key=>wordTable[key].en.includes('{title}'));
 for(const key of ['goal.saved','next.work-on-goal','next.open-due','due.fallback','work.verified','date.due','date.overdue','date.target'])assert.ok(keys.includes(key),key);
 for(const key of keys)for(const code of CODES)for(const mark of ['.','?','\u3002','\u0964','\u061f']){
  const line=words(code,key,{title:'Fictional goal'+mark,day:'Friday'});
  const inside=!wordTable[key][code].endsWith('{title}');
  assert.equal(line,words(code,key,{title:inside?'Fictional goal':'Fictional goal'+mark,day:'Friday'}),key+' '+code+' '+mark);
  if(!inside)assert.ok(line.endsWith('Fictional goal'+mark),key+' '+code+': '+line);
 }
 assert.equal(words('en','work.verified',{title:'How do fictional gardeners plant their first bed?'}),'Godspeed has verified this work: How do fictional gardeners plant their first bed?','a title that ends the line keeps its own mark');
 // Japanese puts the title in quotes: no full stop inside them.
 assert.equal(words('ja','goal.saved',{title:'架空の庭を作る。'}),'保存されている目標の1つは「架空の庭を作る」です。');
 // The brief itself: its fallback, the lines scenario 24 showed, and the goal as saved.
 for(const [code,saidGoal,saidNext] of [['en','One of your saved goals is '+goal.slice(0,-1)+'.','Next: Ask Godspeed to work on '+goal.slice(0,-1)+' and show you one concrete result today.'],['ja','保存されている目標の1つは「架空の庭を作る」です。','次にやること: Godspeedに「架空の庭を作る」に取り組んでもらい、今日具体的な成果を1つ見せてもらってください。']]){
  const {store,query}=workspace(t,code),title=code==='en'?goal:'架空の庭を作る。';
  store.save('goals',{title,status:'adopted'});
  // A dated obligation typed as a sentence too: its date line names it, and the fallback does not say it again.
  if(code==='en')store.save('deadlines',{title:'Make room on the fictional server.',status:'open',due_at:'2026-12-09T12:00:00Z'});
  const provider=async input=>input.kind==='brief-verification'?{passed:false,reason:'The fictional draft is not useful.',rejection_scope:'non-source',rejected_source_ids:[]}:'A fictional draft the reader refuses.';
  const result=await briefing({id:'brief-title-mark-'+code},{store,query,provider,now}),content=sentNote(store,result).content;
  assert.equal(result.fallback,true,code);
  const lines=content.split('\n').map(l=>l.trim());
  assert.ok(lines.includes(saidGoal),code+': '+content);assert.ok(lines.includes(saidNext),code+': '+content);
  assert.doesNotMatch(content,/\.\.|\. and |。」/,code+': '+content);
  assert.equal(query.rows('goals')[0].title,title,'the goal as saved keeps its full stop');
  if(code==='en'){assert.ok(lines.includes('Make room on the fictional server: due Wednesday 9 December.'),content);assert.equal(content.split('Make room on the fictional server').length-1,1,'said once, by its date line: '+content);}
 }
});
