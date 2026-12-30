import {visibleRows} from './visibility.mjs';
import {FOOD_TOTAL_COLUMNS,totalsOf} from './food.mjs';
import {PHONE_SUM_METRICS} from './phone-health-columns.mjs';

// Where the phone receiver and another source both give a day's metric, the value
// written last wins for that day and metric only. A record's updated_at moves only when its value
// changes, so it is when the value was last written. Every other row passes through.
export const PHONE_SOURCE='Health Auto Export';
// The phone receiver marks every record it writes (phone-health.mjs, writeDays). The resolver goes by that
// mark, never by the source's name, so a CSV someone labelled 'Health Auto Export' is a CSV.
export const PHONE_VIA='phone-receiver';
export const MANUAL_VIA='manual';
// ONE RULE for two readings of the same day and metric: the one written last wins (updated_at). When both
// were written at the same moment the phone receiver wins, because it is the live reading and a file is
// an import of an older one; two of the same kind then go by id. The order the rows are read in never
// decides (until now the first one read did).
const later=(a,b)=>{
 const x=String(a.updated_at),y=String(b.updated_at);
 if(x!==y)return y>x?b:a;
 const phoneA=a.via===PHONE_VIA,phoneB=b.via===PHONE_VIA;
 if(phoneA!==phoneB)return phoneA?a:b;
 return String(b.id)>String(a.id)?b:a;
};
export function latestPerDayMetric(rows){
 const best=new Map(),key=row=>row.date_precision==='day'&&row.observed_on?row.observed_on+'\n'+row.metric:null;
 for(const row of rows){const k=key(row);if(k===null)continue;const group=best.get(k)||best.set(k,{rows:[],phone:false,other:false,manual:false}).get(k);group.rows.push(row);group[row.via===PHONE_VIA?'phone':'other']=true;group.manual||=row.via===MANUAL_VIA;}
 const newest=new Map();
 for(const [k,group] of best)if(group.manual)newest.set(k,group.rows.filter(row=>row.via===MANUAL_VIA).reduce(later));else if(group.phone&&group.other)newest.set(k,group.rows.reduce(later));
 return rows.filter(row=>{const k=key(row);return !newest.has(k)||newest.get(k)===row;});
}

const newest=rows=>rows.reduce(later);
const validDay=day=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;
const legacyManual=row=>row.via===undefined&&row.date_precision===undefined&&row.observed_on===undefined&&!Object.hasOwn(row,'source');
const legacyManualDay=(row,timezone)=>{
 if(!legacyManual(row))return row;
 const at=new Date(row.observed_at);if(!Number.isFinite(at.getTime()))return row;
 const observed_on=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
 return {...row,via:MANUAL_VIA,observed_on,date_precision:'day'};
};
const UNKNOWN_STATES=new Set(['may_be_incomplete','not_judged']);
const AUTOMATIC_STATES=new Set(['settled','complete','legacy']);

export const isAutomaticHealthColumn=column=>AUTOMATIC_STATES.has(column?.state);

export function unknownHealthColumns(health){
 return (health?.days||[]).flatMap(day=>Object.entries(day.columns||{}).flatMap(([column,value])=>UNKNOWN_STATES.has(value.state)?[{date:day.date,column,...value,...(day.data_until?{data_until:day.data_until}:{})}]:[]));
}

// WHAT MAY BE SAID ABOUT AN UNKNOWN PHONE DAY (#255, kept on 8 December 2026). A day whose phone data
// stopped before 21:00, and today, are unknown: no number of such a day may be told as that day's
// value, and such a day is never short or missed. Until 8 December 2026 that was kept by throwing
// away every AI reply while any column of the last week was unknown, and a phone that stops sending
// before nine on one evening of the week (common) cost the person every written morning brief and
// every health talk. Now the AI is not given those numbers at all (knownHealth), and a sentence that
// still states one (copied from an older note, say) is cut from a brief (cutUnknownHealth) or
// refuses a coach question (healthSafeReply).

// The health an AI may read: an unknown column keeps its state and loses its value, and a phone row
// stays only where its day's column is complete (as the brief's factual fallback reads it), so
// neither a may_be_incomplete nor a not_judged number reaches the writer.
export function knownHealth(health){
 const days=health?.days||[],complete=new Set(days.flatMap(day=>Object.entries(day.columns||{}).filter(([,column])=>column?.state==='complete').map(([metric])=>day.date+'\n'+metric)));
 return {...health,
  observations:(health?.observations||[]).filter(row=>row.via!==PHONE_VIA||complete.has(row.observed_on+'\n'+row.metric)),
  days:days.map(day=>({...day,columns:Object.fromEntries(Object.entries(day.columns||{}).map(([metric,column])=>[metric,UNKNOWN_STATES.has(column?.state)?{source:column.source,state:column.state}:column]))}))};
}

// The past days of the week the phone sent only part of, each with the phone records it has:
// [{date, source_ids}]. Today is not over, so it is not one of them.
export function partialDays(health){
 const dates=[...new Set(unknownHealthColumns(health).filter(column=>column.state==='may_be_incomplete').map(column=>column.date))].sort();
 return dates.map(date=>({date,source_ids:(health?.observations||[]).filter(row=>row.via===PHONE_VIA&&row.observed_on===date).map(row=>String(row.id))}));
}
// The one sentence about them, never their numbers; '' when there are none.
export function partialDaysSentence(count){
 if(!count)return '';
 return count===1?'Your phone sent only part of one day\'s health data this week, so that day is left out.':'Your phone sent only part of the day\'s health data on '+count+' days this week, so those days are left out.';
}

// The words that name a phone column in a sentence (English and German). A number is only cut
// for in a sentence about health: a small one ("12") needs the column's own words, a large one
// any health word, so a year, a price or an invoice that happens to equal a step count is kept.
const METRIC_WORDS={steps:/step|schritt/i,distance_km:/distance|\bkm\b|kilomet|strecke/i,active_kcal:/kcal|calor|kalor|energ/i,basal_kcal:/kcal|calor|kalor|energ/i,food_kcal:/kcal|calor|kalor|energ/i,protein_g:/protein|\d\s*g\b|gram/i,carbs_g:/carb|kohlenhydrat|\d\s*g\b|gram/i,fat_g:/\bfat|fett|\d\s*g\b|gram/i,flights:/flight|floor|stair|stockwerk|treppe/i};
const metricWords=metric=>METRIC_WORDS[metric]||new RegExp(String(metric).split(/[_\s]+/).filter(word=>word.length>2).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')||'(?!)','i');
const HEALTH_WORDS=/step|schritt|walked\b|gelaufen|gegangen|distance|\bkm\b|kilomet|strecke|kcal|calor|kalor|burn|verbrann|protein|carb|kohlenhydrat|\bfat\b|fett|flights?\b|floors?\b|stair|stockwerk|treppe|\bate\b|eaten|gegessen|\bfood\b|health|gesundheit/i;
const healthWord=(sentence,metric)=>HEALTH_WORDS.test(sentence)||metricWords(metric).test(sentence);
// Calling a day short, missed or behind, or advice to make up for it ("walk more today").
const JUDGED=/\bshort\b|\bmiss(?:ed|ing)?\b|\bbelow\b|\bbehind\b|too (?:few|little)|not enough|\bfell\b|\blow(?:er)?\b|\bbarely\b|\bhardly\b|\bgap\b|catch up|make up for|\bless\b|\bfewer\b|did ?n[o']t (?:reach|hit|get|make|meet)|zu wenig|verpasst|weniger|kaum|nachholen|niedrig/i;
// The words a judgement of one column needs: the column's own, and "walked" for steps and distance.
const judgedWords=(sentence,metric)=>metricWords(metric).test(sentence)||['steps','distance_km'].includes(metric)&&/walked\b|gelaufen|gegangen/i.test(sentence);
const MONTHS=[['january','januar','jan'],['february','februar','feb'],['march','märz','mar','mär'],['april','apr'],['may','mai'],['june','juni','jun'],['july','juli','jul'],['august','aug'],['september','sept','sep'],['october','oktober','oct','okt'],['november','nov'],['december','dezember','dec','dez']];
const WEEKDAYS=[['sunday','sonntag'],['monday','montag'],['tuesday','dienstag'],['wednesday','mittwoch'],['thursday','donnerstag'],['friday','freitag'],['saturday','samstag','sonnabend']];
const todayOf=health=>{
 try{if(health?.as_of)return new Intl.DateTimeFormat('en-CA',{timeZone:health.timezone||'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(health.as_of));}catch{}
 return unknownHealthColumns(health).find(column=>column.state==='not_judged')?.date||null;
};
// The ways a sentence names one day: its date, its weekday, and today or yesterday.
function dayWords(date,today){
 const [year,month,day]=date.split('-').map(Number),d=String(day),months=MONTHS[month-1].join('|');
 const words=[date,`\\b${d}(?:st|nd|rd|th|\\.)?\\s+(?:of\\s+)?(?:${months})\\b`,`\\b(?:${months})\\.?\\s+${d}(?:st|nd|rd|th)?\\b`,`\\b(?:${WEEKDAYS[new Date(Date.UTC(year,month-1,day)).getUTCDay()].join('|')})\\b`];
 if(date===today)words.push('\\btoday\\b','\\bso far\\b','\\bthis morning\\b','\\bheute\\b','\\bbisher\\b');
 if(today&&date===new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10))words.push('\\byesterday\\b','\\blast night\\b','\\bgestern\\b');
 return new RegExp(words.join('|'),'i');
}
// The numbers a sentence states, read with either decimal mark ("2,112", "2.112", "1,5"), leaving
// out dates and clock times.
function statedNumbers(sentence){
 const plain=String(sentence).replace(/\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?::\d{2})?/g,' ');
 const found=[...plain.matchAll(/\d{1,3}(?:[.,\u00a0\u202f' ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g)].map(m=>m[0]);
 return found.flatMap(text=>[text.replace(/[,\u00a0\u202f' ]/g,''),text.replace(/[.\u00a0\u202f' ]/g,'').replace(',','.')].map(Number).filter(Number.isFinite));
}
const sameValue=(stated,value)=>stated===value||stated===Math.round(value)||stated===Math.round(value*10)/10;
// The sentences of a text that break #255 for an unknown phone column: one that states its number
// in a sentence about health, and one that names its day and calls that column short, missed or
// behind there ("You were short on steps on Monday, so walk more today").
export function unknownHealthSentences(text,health){
 const columns=unknownHealthColumns(health);
 if(!columns.length)return [];
 const unknown=columns.map(column=>({metric:column.column,value:Number(column.value)})).filter(column=>Number.isFinite(column.value));
 const today=todayOf(health),days=[...new Set(columns.map(column=>column.date))].map(date=>({words:dayWords(date,today),metrics:columns.filter(column=>column.date===date).map(column=>column.column)}));
 return String(text||'').split(/\r?\n/).flatMap(line=>line.split(/(?<=[.!?])\s+/)).filter(sentence=>{
  const numbers=statedNumbers(sentence);
  if(unknown.some(column=>numbers.some(n=>sameValue(n,column.value))&&(Math.abs(column.value)>=1000?healthWord(sentence,column.metric):metricWords(column.metric).test(sentence))))return true;
  return JUDGED.test(sentence)&&days.some(day=>day.words.test(sentence)&&day.metrics.some(metric=>judgedWords(sentence,metric)));
 });
}

const replyText=(raw,field)=>{const value=typeof raw==='string'?raw:raw?.[field];if(typeof value!=='string'||!value.trim())throw Error('Assistant returned no '+field);return value;};

// A brief loses only the sentences that state an unknown day's number or judge that day: {text,
// cut}. Lines left empty go, and blank lines stay single.
export function cutUnknownHealth(raw,field,health){
 const value=replyText(raw,field),stated=new Set(unknownHealthSentences(value,health));
 if(!stated.size)return {text:value,cut:[]};
 const cut=[],lines=[];
 for(const line of value.split(/\r?\n/)){
  const parts=line.split(/(?<=[.!?])\s+/),left=parts.filter(sentence=>{if(stated.has(sentence)){cut.push(sentence);return false;}return true;});
  const kept=left.length===parts.length?line:left.join(' ');
  if(kept.trim()){lines.push(kept);continue;}
  if(!line.trim()&&lines.length&&lines.at(-1).trim())lines.push('');
 }
 while(lines.length&&!lines.at(-1).trim())lines.pop();
 return {text:lines.join('\n'),cut};
}

// A coach question is one question: one that states an unknown day's number, or judges that day,
// is refused whole.
export function healthSafeReply(raw,field,health){
 const value=replyText(raw,field),stated=unknownHealthSentences(value,health);
 if(stated.length)throw Error('Assistant output states a number from a day the phone sent only part of, or judges that day');
 return value;
}

// A CSV day is a day, not a manufactured precise observation time.
export function currentHealth(query,{now=Date.now(),days=7}={}){
 return query.withSnapshot(()=>{
  const timezone=query.rows('settings').find(row=>row.id==='installation')?.timezone||'UTC';
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
  const oldestDay=new Date(Date.parse(today+'T00:00:00Z')-days*86400000).toISOString().slice(0,10);
  const fresh=row=>{
   if(row.date_precision==='day'&&row.observed_on){const day=String(row.observed_on),parsed=Date.parse(day+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===day&&day<=today&&day>=oldestDay;}
   const at=Date.parse(row.observed_at||row.created_at);
   return Number.isFinite(at)&&at<=now&&at>=now-days*86400000;
  };
  const all=visibleRows(query,'health_observations'),current=all.map(row=>({row:legacyManualDay(row,timezone),legacy:legacyManual(row)})).filter(({row,legacy})=>fresh(row)&&(!legacy||Date.parse(row.observed_at)<=now)).map(({row})=>row),observations=latestPerDayMetric(current);
  const healthByDay=new Map(),phoneUntil=new Map();
  for(const row of observations){
   const day=row.date_precision==='day'&&validDay(row.observed_on)?row.observed_on:null;if(!day)continue;
   const metrics=healthByDay.get(day)||healthByDay.set(day,new Map()).get(day),rows=metrics.get(row.metric)||metrics.set(row.metric,[]).get(row.metric);rows.push(row);
   if(row.via===PHONE_VIA&&typeof row.data_until==='string'&&(!phoneUntil.has(day)||row.data_until>phoneUntil.get(day)))phoneUntil.set(day,row.data_until);
  }
  const foodByDay=new Map(),foodCollections=new Set(visibleRows(query,'collections').filter(row=>row.tracker?.specialist==='food').map(row=>row.id));
  for(const row of visibleRows(query,'collection_items')){
   if(!foodCollections.has(row.collection_id))continue;const day=String(row.data?.when||'').slice(0,10);
   if(validDay(day)&&day>=oldestDay&&day<=today)(foodByDay.get(day)||foodByDay.set(day,[]).get(day)).push(row);
  }
  const dayKeys=new Set([...healthByDay.keys(),...foodByDay.keys()]);
  const state=[...dayKeys].sort().map(date=>{
   const columns={},metrics=healthByDay.get(date),food=foodByDay.get(date);
   for(const metric of [...new Set([...Object.values(PHONE_SUM_METRICS),...(metrics?.keys()||[])])]){
    const rows=metrics?.get(metric)||[],manual=rows.filter(row=>row.via===MANUAL_VIA);
    if(manual.length){const row=newest(manual);columns[metric]={value:row.value,source:'manual',state:'settled'};continue;}
    if(food&&Object.hasOwn(FOOD_TOTAL_COLUMNS,metric)){const totals=totalsOf(food);columns[metric]={value:totals[FOOD_TOTAL_COLUMNS[metric]],source:'food_tracker',state:'settled'};continue;}
    if(!rows.length)continue;
    const row=newest(rows);
    if(row.via===PHONE_VIA){const data_until=phoneUntil.get(date),status=date===today?'not_judged':data_until>'21:00:00'?'complete':'may_be_incomplete';columns[metric]={value:row.value,source:'phone',state:status};}
    else columns[metric]={value:row.value,source:'legacy',state:'legacy'};
   }
   return {date,...(phoneUntil.has(date)?{data_until:phoneUntil.get(date)}:{}),columns};
  });
  return {observations,days:state,has_fresh_measurements:!!observations.length||!!state.length,as_of:new Date(now).toISOString(),timezone,window_days:days,excluded_stale_or_future:all.length-current.length};
 });
}
