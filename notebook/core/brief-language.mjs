// THE NOTE'S DAYS AND LANGUAGE ARE THE PROGRAM'S, NOT A MODEL'S (8 December 2026). On a copy of a
// real install the plain-words check refused "Am Montag wurden 4.198 Schritte ... aufgezeichnet",
// saying 7 December 2026 was a Sunday; the rewrite said "Sonntag", and the next check refused that
// as Monday (it is Monday), so the sentence was dropped. The same brief wrote its health sentences in
// German and the rest in English, and a check refused the mix. Now the program gives the writer, the
// repair and every check each date with its weekday in one language it chose, and itself refuses a
// sentence that gives a date the wrong weekday or is written in another language.

// The 13 languages of the brief (release 2.0.0-beta.44). English and German keep their written-out
// names and day forms exactly; the other eleven take weekday and month names from the JavaScript
// runtime's Intl.DateTimeFormat with the locale below (Gregorian calendar, Latin digits).
export const LANGUAGES=Object.freeze({en:'English',es:'Spanish',pt:'Portuguese',fr:'French',de:'German',it:'Italian',nl:'Dutch',hi:'Hindi',ja:'Japanese',ko:'Korean',id:'Indonesian',tr:'Turkish',ar:'Arabic'});
const LOCALES={es:'es-ES',pt:'pt-BR',fr:'fr-FR',it:'it-IT',nl:'nl-NL',hi:'hi-IN',ja:'ja-JP',ko:'ko-KR',id:'id-ID',tr:'tr-TR',ar:'ar-SA'};
const WEEKDAYS={en:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'],de:['Sonntag','Montag','Dienstag','Mittwoch','Donnerstag','Freitag','Samstag']};
const MONTHS={en:['January','February','March','April','May','June','July','August','September','October','November','December'],de:['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember']};

// The language of the person's notes: the installation's setting ("language": "de"), else English.
// The notebook keeps no record of what language the person writes to their assistant in, so there is
// nothing else to read it from.
export function briefLanguage(store){
 const code=String(store.get('settings','installation')?.language||'').trim().toLowerCase().slice(0,2);
 return Object.hasOwn(LANGUAGES,code)?code:'en';
}

// Saves the brief's language in the installation settings; a code that is not one of the 13 is refused.
// Setup and Settings call this.
export function setBriefLanguage(store,code){
 const value=String(code||'').trim().toLowerCase();
 if(!Object.hasOwn(LANGUAGES,value))throw new Error('The brief cannot be written in "'+code+'"; the languages are '+Object.keys(LANGUAGES).join(', ')+'.');
 store.save('settings',{id:'installation',language:value});
 return value;
}

const shift=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const formatter=(language,options)=>new Intl.DateTimeFormat(LOCALES[language]+'-u-ca-gregory-nu-latn',{timeZone:'UTC',...options});
const utc=(y,m,d)=>new Date(Date.UTC(y,m-1,d));
// The weekday and month names of a language other than English and German, from Intl (Sunday first).
const NAMES=new Map();
function namesOf(language){
 if(!NAMES.has(language)){
  const weekday=formatter(language,{weekday:'long'}),short=formatter(language,{weekday:'narrow'}),month=formatter(language,{month:'long'});
  NAMES.set(language,{weekdays:Array.from({length:7},(_,i)=>weekday.format(utc(2026,12,6+i))),narrow:Array.from({length:7},(_,i)=>short.format(utc(2026,12,6+i))),months:Array.from({length:12},(_,i)=>month.format(utc(2026,i+1,15)))});
 }
 return NAMES.get(language);
}
export const weekdayOf=(day,language='en')=>(WEEKDAYS[language]||namesOf(language).weekdays)[new Date(day+'T00:00:00Z').getUTCDay()];

// A month and day without the year, in the language's usual form: "4 December", "4. Dezember",
// "4 de diciembre", "12月4日".
export function dayAndMonth(day,language='en'){
 const [y,m,d]=day.split('-').map(Number);
 if(language==='en')return d+' '+MONTHS.en[m-1];
 if(language==='de')return d+'. '+MONTHS.de[m-1];
 return formatter(language,{day:'numeric',month:'long'}).format(utc(y,m,d));
}

// A day in words, the same however the machine's date library writes dates: "Tuesday 8 December",
// "Dienstag, 8. Dezember", with " 2027" when the year is asked for.
export function dayInWords(day,language='en',{year=false}={}){
 const [y,m,d]=day.split('-').map(Number);
 if(language!=='en'&&language!=='de'){
  // Japanese writes "12月8日(火)"; every other language takes the runtime's own full date.
  if(language==='ja')return (year?y+'年':'')+m+'月'+d+'日('+namesOf('ja').narrow[utc(y,m,d).getUTCDay()]+')';
  return formatter(language,{weekday:'long',day:'numeric',month:'long',...(year?{year:'numeric'}:{})}).format(utc(y,m,d));
 }
 const weekday=weekdayOf(day,language),month=MONTHS[language][m-1];
 return (language==='de'?weekday+', '+d+'. '+month:weekday+' '+d+' '+month)+(year?' '+y:'');
}

// Each day from a week back to two weeks ahead, with its weekday in the note's language: the only
// weekdays the writer, a repair or a check may go by.
export function calendar(today,language='en'){
 const relation={[shift(today,-1)]:'yesterday',[today]:'today',[shift(today,1)]:'tomorrow'};
 return Array.from({length:22},(_,i)=>shift(today,i-7)).map(date=>({date,weekday:weekdayOf(date,language),...(relation[date]?{relation:relation[date]}:{})}));
}

// A sentence ends at . ! or ?, but not after a day number ("7. Dezember") or a list number ("1. Spend").
// Japanese and Chinese full stops end a sentence without a space after them.
const SPLIT=/(?<!\b\d{1,2}\.)(?<=[.!?।؟])\s+|(?<=[。！？])\s*/;
const sentencesOf=line=>line.split(SPLIT).filter(s=>s.trim());
const DAY_INDEX=new Map(Object.values(WEEKDAYS).flatMap(names=>names.map((name,i)=>[name.toLowerCase(),i])));
const WEEKDAY=new RegExp('\\b('+[...DAY_INDEX.keys()].join('|')+')\\b','gi');
const MONTH_INDEX=new Map(Object.values(MONTHS).flatMap(names=>names.flatMap((name,i)=>[[name.toLowerCase(),i+1],[name.slice(0,3).toLowerCase(),i+1]])));
MONTH_INDEX.set('mär',3);MONTH_INDEX.set('maerz',3);MONTH_INDEX.set('sept',9);
// A month is a month only when it is written with a capital, as both languages write it: "9 may still
// be free" names no date.
const MONTH='('+[...MONTH_INDEX.keys()].sort((a,b)=>b.length-a.length).map(name=>name[0].toUpperCase()+name.slice(1)).join('|')+')';
const DATES=[
 {re:/\b(\d{4})-(\d{2})-(\d{2})\b/g,parts:m=>[+m[1],+m[2],+m[3]]},
 {re:new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?'+MONTH+'\\.?(?:\\s+(\\d{4}))?\\b','g'),parts:m=>[m[3]?+m[3]:null,MONTH_INDEX.get(m[2].toLowerCase()),+m[1]]},
 {re:new RegExp('\\b'+MONTH+'\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?','g'),parts:m=>[m[3]?+m[3]:null,MONTH_INDEX.get(m[1].toLowerCase()),+m[2]]},
 {re:/\b(\d{1,2})\.(\d{1,2})\.(\d{4})?(?!\d)/g,parts:m=>[m[3]?+m[3]:null,+m[2],+m[1]]},
];
const iso=(y,m,d)=>{const v=new Date(Date.UTC(y,m-1,d));return v.getUTCMonth()===m-1&&v.getUTCDate()===d?v.toISOString().slice(0,10):null;};
// A date with its year is that date. A date without one is judged only when it falls in the calendar
// the note was given (a week back to two weeks ahead); any other year is a guess, and a guess never
// refuses a sentence ("Friday, 5 March" in December may well be next March).
function dateOf([year,month,day],today){
 if(!month||!day)return null;
 if(year)return iso(year,month,day);
 const base=+today.slice(0,4),from=shift(today,-7),to=shift(today,14);
 return [base-1,base,base+1].map(y=>iso(y,month,day)).find(date=>date&&date>=from&&date<=to)||null;
}
// Only separators between a weekday and its date: "Monday, 7 December", "Montag, den 7. Dezember",
// "7 December (Monday)", "today, Tuesday", "martes 8 de diciembre", "12月8日(火)".
const JOINED=/^[\s,、，،:(（]*(?:(?:the|den|der|am|on|el|le|il|lo|o|op|het|di|du|em|no|pada|hari|tanggal)\s+)?$/i,JOINED_AFTER=/^[\s,、，،]*[(（]?\s*$/;
const RELATIVE=[[/\b(today|heute)\b/gi,0],[/\b(yesterday|gestern)\b/gi,-1],[/\b(tomorrow)\b/gi,1]];

// What a language other than English and German adds to the checks (English and German are always
// checked, as before): its weekday names, found without word boundaries in Japanese and Korean, and the
// forms its dates are written in. null for English and German.
const EXTRA=new Map();
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function extraOf(language){
 if(language==='en'||language==='de'||!Object.hasOwn(LANGUAGES,language))return null;
 if(EXTRA.has(language))return EXTRA.get(language);
 const {weekdays,narrow,months}=namesOf(language),index=new Map(weekdays.map((name,i)=>[name.toLowerCase(),i]));
 let weekday,dates;
 if(language==='ja'||language==='ko'){
  narrow.forEach((name,i)=>index.set(name,i));
  // The long name ("火曜日", "화요일") anywhere; the one-character name only in brackets, as in "12月8日(火)".
  weekday=new RegExp(weekdays.map(escape).join('|')+'|(?<=[(（])['+narrow.join('')+'](?=[)）])','g');
  dates=[{re:language==='ja'?/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/g:/(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일/g,parts:m=>[m[1]?+m[1]:null,+m[2],+m[3]]}];
 }else{
  const edge=['(?<![\\p{L}\\p{M}])','(?![\\p{L}\\p{M}])'],monthIndex=new Map(months.map((name,i)=>[name.toLowerCase(),i+1])),monthNames=[...monthIndex.keys()].sort((a,b)=>b.length-a.length).map(escape).join('|');
  weekday=new RegExp(edge[0]+'('+weekdays.map(name=>escape(name.toLowerCase())).sort((a,b)=>b.length-a.length).join('|')+')'+edge[1],'giu');
  dates=[{re:new RegExp('(?<![\\p{L}\\p{M}\\d])(\\d{1,2})(?:er|º|\\.)?\\s+(?:de\\s+|del\\s+|d[\'’]\\s*)?('+monthNames+')'+edge[1]+'(?:\\s+(?:de\\s+)?(\\d{4}))?','giu'),parts:m=>[m[3]?+m[3]:null,monthIndex.get(m[2].toLowerCase()),+m[1]]}];
 }
 const value={index,weekday,dates};
 EXTRA.set(language,value);
 return value;
}

// The sentences of a text that give a date a weekday it does not have: [{sentence, date, said, weekday}].
export function weekdayErrors(text,today,language='en'){
 const out=[],extra=extraOf(language);
 for(const sentence of String(text||'').split(/\r?\n/).flatMap(sentencesOf)){
  const days=[...sentence.matchAll(WEEKDAY)].map(m=>({index:m.index,end:m.index+m[0].length,said:m[0],day:DAY_INDEX.get(m[0].toLowerCase())}));
  if(extra)for(const m of sentence.matchAll(extra.weekday))days.push({index:m.index,end:m.index+m[0].length,said:m[0],day:extra.index.get(m[0].toLowerCase())});
  if(!days.length)continue;
  const dates=[...[...DATES,...(extra?.dates||[])].flatMap(({re,parts})=>[...sentence.matchAll(re)].map(m=>({index:m.index,end:m.index+m[0].length,date:dateOf(parts(m),today)}))),
   ...RELATIVE.flatMap(([re,offset])=>[...sentence.matchAll(re)].map(m=>({index:m.index,end:m.index+m[0].length,date:shift(today,offset)})))].filter(d=>d.date);
  for(const day of days){
   const date=dates.find(d=>d.index>=day.end&&JOINED.test(sentence.slice(day.end,d.index)))||dates.find(d=>d.end<=day.index&&JOINED_AFTER.test(sentence.slice(d.end,day.index)));
   if(date&&new Date(date.date+'T00:00:00Z').getUTCDay()!==day.day){out.push({sentence,date:date.date,said:day.said,weekday:weekdayOf(date.date,language)});break;}
  }
 }
 return out;
}

// Official release timestamps are supplied by the program. These are date spans in the writer's
// own prose, using the same calendar vocabulary as the weekday check.
function dateSpans(text,language='en'){
 const extra=extraOf(language);
 const spans=[...text.matchAll(WEEKDAY),...(extra?[...text.matchAll(extra.weekday)]:[])];
 for(const {re,parts} of [...DATES,...(extra?.dates||[])]){
  for(const match of text.matchAll(re)){
   const [year,month,day]=parts(match);
   if(iso(year||2000,month,day)&&!/(?<=\d)\.$/.test(text.slice(0,match.index)))spans.push(match);
  }
 }
 const relative=new Intl.RelativeTimeFormat(LOCALES[language]||LOCALES.en,{numeric:'auto'});
 const terms=[...new Set([-1,0,1].map(offset=>relative.format(offset,'day')).concat(['today','yesterday','tomorrow']))];
 const relativeDates=new RegExp('(?<![\\p{L}\\p{M}])(?:'+terms.map(escape).join('|')+')(?![\\p{L}\\p{M}])','giu');
 spans.push(...text.matchAll(relativeDates));
 spans.push(...text.matchAll(/\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*(?:am|pm|UTC|GMT))?\b/gi));
 return spans.map(match=>({start:match.index,end:match.index+match[0].length})).sort((a,b)=>a.start-b.start||b.end-a.end);
}

const DATE_JOIN=/^[\s,，、()（）-]*(?:(?:at|um|à)\s+)?$/iu;
const DATE_LEAD=/(?:\s|^)(?:(?:on|at|am|um|vom|el|le|il|op|em|pada|geçen|last|this|den|the)\s+)+$/iu;
const ARTICLE=/^(?:the|el|le|il)$/iu;
// The words after the last comma before a date, when they are only a short aside ("published").
const ASIDE=/[,，、]\s*(?:[\p{L}\p{M}'’-]+\s*){0,3}$/u;
const capital=text=>{const t=text.trimStart();return t.charAt(0).toLocaleUpperCase()+t.slice(1);};
export function withoutReleaseTiming(text,language='en'){
 return sentencesOf(String(text||'')).map(sentence=>{
  const spans=dateSpans(sentence,language),phrases=[];
  for(const span of spans){
   const previous=phrases.at(-1);
   if(previous&&(span.start<=previous.end||DATE_JOIN.test(sentence.slice(previous.end,span.start))))previous.end=Math.max(previous.end,span.end);
   else phrases.push({...span});
  }
  for(const {start,end} of phrases.reverse()){
   const before=sentence.slice(0,start),after=sentence.slice(end),lead=DATE_LEAD.exec(before);
   if(lead){
    const head=before.slice(0,lead.index).trimEnd(),article=ARTICLE.exec(lead[0].trim());
    // "The 12 December release ..." keeps its article: "The release ...".
    sentence=head?head+after.replace(/^\s*[,，、]\s*/u,', '):capital((article?article[0]+' ':'')+after.replace(/^\s*[,，、]\s*/u,'').trimStart());
    continue;
   }
   if(!before.trim()&&/^\s*[,，、]/u.test(after)){sentence=capital(after.replace(/^\s*[,，、]\s*/u,''));continue;}
   if(before.trim()&&/^[\s.!?。！？।]*$/u.test(after)){sentence=before.trimEnd()+after;continue;}
   // A date inside the sentence leaves the sentence: "landed 12 December with" becomes "landed with",
   // and an aside that only carried it goes with it: "The update, published 12 December 2026, removes"
   // becomes "The update removes" (20 December 2026: the whole sentence was dropped, leaving a release
   // line with its citation and no words).
   const aside=ASIDE.exec(before);
   if(aside&&/^\s*[,，、]/u.test(after)){sentence=before.slice(0,aside.index)+after.replace(/^\s*[,，、]\s*/u,' ');continue;}
   sentence=(before.trimEnd()+' '+after.trimStart()).replace(/\s+([,，、.!?。！？])/gu,'$1').replace(/([,，、])\s*[,，、]/gu,'$1');
  }
  return sentence.replace(/\s{2,}/gu,' ').trim();
 }).filter(Boolean).join(' ');
}

// GitHub release notes can have their own date heading even though the release API supplies the
// timestamp. Remove that labeled metadata while keeping the surrounding release notes.
export function withoutReleaseDateField(text){
 const source=String(text||''),fields=[...source.matchAll(/(?:\*{1,2})?\bRelease\s+Date(?:\*{1,2})?\s*:\s*\**\s*/gi)];
 let result=source;
 for(const field of fields.reverse()){
  const start=field.index+field[0].length,spans=dateSpans(source.slice(start,start+75));
  if(!spans.length||spans[0].start!==0)continue;
  let end=spans[0].end;
  for(const span of spans.slice(1)){
   if(span.start>end&&!DATE_JOIN.test(source.slice(start+end,start+span.start)))break;
   end=Math.max(end,span.end);
  }
  const after=result.slice(start+end).replace(/^\**[ \t]*(?:[·|.][ \t]*)?/u,'');
  result=result.slice(0,field.index).trimEnd()+' '+after;
 }
 return result.trim();
}

// Which of the two languages a sentence is written in, by its common words: 'en', 'de' or null when
// it is too short or mixed to tell. Quoted text and links do not count: a title or a name copied from
// the sources stays as it was written.
const COMMON={
 en:/\b(the|and|is|are|was|were|with|for|of|to|you|your|today|yesterday|this|that|not|it|on|at|from|have|has|had|will|be|been|there|what|which|steps|hours|sleep|recorded|walked|ready|needs?)\b/gi,
 de:/\b(der|die|das|und|ist|sind|war|waren|wurde|wurden|mit|für|auf|nicht|ein|eine|einen|einem|einer|dem|den|des|zu|von|bei|heute|gestern|ich|du|wir|auch|noch|nur|schon|aber|oder|wenn|dass|sich|im|am|um|aus|Schritte|Stunden|Schlaf|aufgezeichnet|nächste|nächsten|gelaufen|bereit)\b/gi,
};
// A name in the middle of a sentence: capitalised words joined by one or two of the small words names
// are built with, "the Antrag auf Verlängerung des Ausweises", "the Rechnung von der Werkstatt",
// "Bank of America". Those small words are the name's, not the sentence's, so they do not count (a
// review found English sentences with a German title in them cut as German).
const CAP='\\p{Lu}[\\p{L}\\p{M}\'’-]*';
const JOIN='(?:auf|des|der|die|das|dem|den|von|vom|bei|für|zum|zur|und|im|am|an|in|of|the|and|for|on|at|de|la|du|van)';
const NAME=new RegExp('(?<=\\p{L}[\\p{L},]*\\s+)'+CAP+'(?:\\s+'+CAP+')*(?:(?:\\s+'+JOIN+'){1,2}\\s+'+CAP+'(?:\\s+'+CAP+')*)+','gu');
// In a brief in any other language the same words are judged more strictly: only the words that are
// plainly English or plainly German count, and three of them, so a Dutch or Indonesian sentence that
// shares "is" or "of" with English is never taken for English.
const STRICT={
 en:/\b(the|and|with|your|you|this|that|not|from|have|has|had|will|been|there|what|which|today|yesterday|are|were|for|steps|hours|sleep|recorded|walked|ready|needs?)\b/gi,
 de:/\b(und|nicht|ist|sind|wurde|wurden|ein|eine|einen|einem|einer|mit|für|auf|heute|gestern|ich|auch|noch|nur|schon|aber|oder|wenn|dass|sich|Schritte|Stunden|Schlaf|aufgezeichnet|nächste|nächsten|gelaufen|bereit)\b/gi,
};
export function languageOf(sentence,language='en'){
 const plain=String(sentence).replace(/https?:\/\/\S+/g,' ').replace(/"[^"]*"|“[^”]*”|„[^“”]*[“”]|«[^»]*»/g,' ').replace(NAME,' ');
 if(language!=='en'&&language!=='de'){
  const en=(plain.match(STRICT.en)||[]).length,de=(plain.match(STRICT.de)||[]).length;
  return de>=3&&de>=3*en?'de':en>=3&&en>=3*de?'en':null;
 }
 const en=(plain.match(COMMON.en)||[]).length,de=(plain.match(COMMON.de)||[]).length;
 // One language clearly ahead, or it is not told: a wrong cut costs the person a true sentence.
 if(de>=2&&de>=2*en)return 'de';
 if(en>=2&&en>=2*de)return 'en';
 return null;
}

// The sentences of a text written in another language than the note's: [{sentence, language}].
export function languageErrors(text,language='en'){
 return String(text||'').split(/\r?\n/).flatMap(sentencesOf).map(sentence=>({sentence,language:languageOf(sentence,language)})).filter(s=>s.language&&s.language!==language);
}

// The text without these sentences: {text, cut}. Lines left empty go, and blank lines stay single.
export function cutSentences(text,sentences){
 const drop=new Set(sentences),cut=[],lines=[];
 if(!drop.size)return {text,cut};
 for(const line of String(text).split(/\r?\n/)){
  const parts=line.split(SPLIT),left=parts.filter(s=>{if(drop.has(s)){cut.push(s);return false;}return true;});
  const kept=left.length===parts.length?line:left.join(' ');
  if(kept.trim()){lines.push(kept);continue;}
  if(!line.trim()&&lines.length&&lines.at(-1).trim())lines.push('');
 }
 while(lines.length&&!lines.at(-1).trim())lines.pop();
 return {text:lines.join('\n'),cut};
}
