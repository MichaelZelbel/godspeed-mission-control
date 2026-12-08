// THE NOTE'S DAYS AND LANGUAGE ARE THE PROGRAM'S, NOT A MODEL'S (8 December 2026). On a copy of a
// real install the plain-words check refused "Am Montag wurden 4.198 Schritte ... aufgezeichnet",
// saying 7 December 2026 was a Sunday; the rewrite said "Sonntag", and the next check refused that
// as Monday (it is Monday), so the sentence was dropped. The same brief wrote its health sentences in
// German and the rest in English, and a check refused the mix. Now the program gives the writer, the
// repair and every check each date with its weekday in one language it chose, and itself refuses a
// sentence that gives a date the wrong weekday or is written in another language.

export const LANGUAGES=Object.freeze({en:'English',de:'German'});
const WEEKDAYS={en:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'],de:['Sonntag','Montag','Dienstag','Mittwoch','Donnerstag','Freitag','Samstag']};
const MONTHS={en:['January','February','March','April','May','June','July','August','September','October','November','December'],de:['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember']};

// The language of the person's notes: the installation's setting ("language": "de"), else English.
// The notebook keeps no record of what language the person writes to their assistant in, so there is
// nothing else to read it from.
export function briefLanguage(store){
 const code=String(store.get('settings','installation')?.language||'').trim().toLowerCase().slice(0,2);
 return Object.hasOwn(LANGUAGES,code)?code:'en';
}

const shift=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
export const weekdayOf=(day,language='en')=>WEEKDAYS[language][new Date(day+'T00:00:00Z').getUTCDay()];

// A day in words, the same however the machine's date library writes dates: "Tuesday 8 December",
// "Dienstag, 8. Dezember", with " 2027" when the year is asked for.
export function dayInWords(day,language='en',{year=false}={}){
 const [y,m,d]=day.split('-').map(Number),weekday=weekdayOf(day,language),month=MONTHS[language][m-1];
 return (language==='de'?weekday+', '+d+'. '+month:weekday+' '+d+' '+month)+(year?' '+y:'');
}

// Each day from a week back to two weeks ahead, with its weekday in the note's language: the only
// weekdays the writer, a repair or a check may go by.
export function calendar(today,language='en'){
 const relation={[shift(today,-1)]:'yesterday',[today]:'today',[shift(today,1)]:'tomorrow'};
 return Array.from({length:22},(_,i)=>shift(today,i-7)).map(date=>({date,weekday:weekdayOf(date,language),...(relation[date]?{relation:relation[date]}:{})}));
}

// A sentence ends at . ! or ?, but not after a day number ("7. Dezember") or a list number ("1. Spend").
const SPLIT=/(?<!\b\d{1,2}\.)(?<=[.!?])\s+/;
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
// "7 December (Monday)", "today, Tuesday".
const JOINED=/^[\s,(]*(?:(?:the|den|der|am|on)\s+)?$/i,JOINED_AFTER=/^[\s,]*\(?\s*$/;
const RELATIVE=[[/\b(today|heute)\b/gi,0],[/\b(yesterday|gestern)\b/gi,-1],[/\b(tomorrow)\b/gi,1]];

// The sentences of a text that give a date a weekday it does not have: [{sentence, date, said, weekday}].
export function weekdayErrors(text,today,language='en'){
 const out=[];
 for(const sentence of String(text||'').split(/\r?\n/).flatMap(sentencesOf)){
  const days=[...sentence.matchAll(WEEKDAY)].map(m=>({index:m.index,end:m.index+m[0].length,said:m[0],day:DAY_INDEX.get(m[0].toLowerCase())}));
  if(!days.length)continue;
  const dates=[...DATES.flatMap(({re,parts})=>[...sentence.matchAll(re)].map(m=>({index:m.index,end:m.index+m[0].length,date:dateOf(parts(m),today)}))),
   ...RELATIVE.flatMap(([re,offset])=>[...sentence.matchAll(re)].map(m=>({index:m.index,end:m.index+m[0].length,date:shift(today,offset)})))].filter(d=>d.date);
  for(const day of days){
   const date=dates.find(d=>d.index>=day.end&&JOINED.test(sentence.slice(day.end,d.index)))||dates.find(d=>d.end<=day.index&&JOINED_AFTER.test(sentence.slice(d.end,day.index)));
   if(date&&new Date(date.date+'T00:00:00Z').getUTCDay()!==day.day){out.push({sentence,date:date.date,said:day.said,weekday:weekdayOf(date.date,language)});break;}
  }
 }
 return out;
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
export function languageOf(sentence){
 const plain=String(sentence).replace(/https?:\/\/\S+/g,' ').replace(/"[^"]*"|“[^”]*”|„[^“”]*[“”]|«[^»]*»/g,' ').replace(NAME,' ');
 const en=(plain.match(COMMON.en)||[]).length,de=(plain.match(COMMON.de)||[]).length;
 // One language clearly ahead, or it is not told: a wrong cut costs the person a true sentence.
 if(de>=2&&de>=2*en)return 'de';
 if(en>=2&&en>=2*de)return 'en';
 return null;
}

// The sentences of a text written in another language than the note's: [{sentence, language}].
export function languageErrors(text,language='en'){
 return String(text||'').split(/\r?\n/).flatMap(sentencesOf).map(sentence=>({sentence,language:languageOf(sentence)})).filter(s=>s.language&&s.language!==language);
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
