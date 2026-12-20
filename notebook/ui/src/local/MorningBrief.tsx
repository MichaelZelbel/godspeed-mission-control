import {useEffect,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Loader2} from 'lucide-react';
import {showDate} from '@/lib/local-date';

// Settings > Morning brief (2.0.0-beta.44, ticket 18, #1466; notebook/core/brief-settings.mjs). Every
// question the installers ask about the brief is answered and changed here: its hour and zone, its
// language, the areas the person follows and what is at stake for them there, Gmail and LinkedIn, the
// calendars by their secret address, every source's one sentence, on or off and removal, how long each
// setup step takes, and a brief sent at once. A calendar's secret address is sent to the notebook once
// and never shown again: the field is emptied the moment it is sent, and the page never holds it.

// The 13 languages of the brief, each by its own name.
export const BRIEF_LANGUAGES:[string,string][]=[['en','English'],['es','Español'],['pt','Português'],['fr','Français'],['de','Deutsch'],['it','Italiano'],['nl','Nederlands'],['hi','हिन्दी'],['ja','日本語'],['ko','한국어'],['id','Bahasa Indonesia'],['tr','Türkçe'],['ar','العربية']];
const languageName=(code?:string|null)=>BRIEF_LANGUAGES.find(([c])=>c===code)?.[1]||code||'';
const ALL_DAYS=[0,1,2,3,4,5,6];
const DAY_NAMES=['Sundays','Mondays','Tuesdays','Wednesdays','Thursdays','Fridays','Saturdays'];
const GOOGLE_SECRET_ADDRESS='https://support.google.com/calendar/answer/37648';

type Last={ok:boolean;today:boolean;at:string|null;count:number|null;error_kind:string|null;words:string|null}|null;
type Source={id:string;kind:string;label:string;note:string|null;enabled:boolean;area:string|null;site?:string|null;maker?:boolean;query?:string|null;lang?:string|null;link_here?:boolean;last:Last};
type Area={id:string;name:string;stake:string|null;languages:string[]};
type Proposed={id:string;kind:'feed'|'search';label:string;url?:string;site?:string|null;maker?:boolean;query?:string;lang?:string};
type Settings={available:boolean;here?:boolean;owner?:string|null;
  when?:{routine:{id:string;time:string|null;times:string[]|null;weekdays:number[]|null;paused:boolean;delivery:'telegram'|'notebook'}|null;zone:string|null};
  language?:string;areas?:Area[];sources?:Source[];gmail?:{connected:boolean;address:string|null;window:boolean};
  observed_state?:{on:boolean;site:string;author:string;link:string};
  setup_times?:{gmail_app_password_minutes:number|null;calendar_link_minutes:number|null;telegram_qr_minutes:number|null};search_seconds?:number};

async function call(route:string,body?:unknown){
  const r=await fetch('/api/'+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(data.error||'Something went wrong');
  return data;
}
const brief=(body:Record<string,unknown>)=>call('brief/settings',body);

const KIND_NAMES:Record<string,string>={watch:'Your watch topics',mail:'Email',linkedin:'LinkedIn',calendar:'Calendar',feed:'News from a site',search:'News search'};
const DROPPED:Record<string,string>={'not-an-address':'not a web address','news-aggregator':'a news aggregator, whose terms allow it only in personal feed readers','too-many':'more than the brief reads','no-feed':'no news feed found','unreachable':'the site did not answer','other-language':'not in this area\'s languages','failed':'could not be checked'};
const hostOf=(address?:string|null)=>{try{return new URL(String(address)).hostname.replace(/^www\./,'');}catch{return address||'';}};
const minutes=(n:number|null|undefined)=>n==null?null:n===1?'1 minute':n+' minutes';
const daysWords=(days:number[]|null|undefined)=>!days||days.length===7?'every day':days.length===1?'on '+DAY_NAMES[days[0]]:'on '+days.map(d=>DAY_NAMES[d]).join(', ');

// A message near the part it belongs to.
type Said={part:string;text:string;error?:boolean}|null;
function Say({said,part}:{said:Said;part:string}){
  if(!said||said.part!==part)return null;
  return said.error?<p role="alert" className="text-red-500">{said.text}</p>:<p role="status">{said.text}</p>;
}

// Removing anything asks first and says what is deleted with it.
function Remove({name,what,onRemove,busy}:{name:string;what:string;onRemove:()=>Promise<void>;busy:boolean}){
  const [asking,setAsking]=useState(false);
  if(!asking)return <Button type="button" variant="outline" className="min-h-11" disabled={busy} aria-label={'Remove '+name} onClick={()=>setAsking(true)}>Remove</Button>;
  return <div role="alertdialog" aria-label={'Remove '+name+'?'} className="border rounded p-3 space-y-2">
    <p>{what}</p>
    <div className="flex gap-2 flex-wrap">
      <Button type="button" variant="destructive" className="min-h-11" disabled={busy} onClick={async()=>{await onRemove();setAsking(false);}}>Remove and delete</Button>
      <Button type="button" variant="outline" className="min-h-11" onClick={()=>setAsking(false)}>Keep it</Button>
    </div>
  </div>;
}

export function MorningBrief(){
  const qc=useQueryClient();
  const settings=useQuery({queryKey:['brief-settings'],queryFn:()=>call('brief/settings') as Promise<Settings>});
  const data=settings.data;
  const linkedin=useQuery({queryKey:['brief-linkedin'],queryFn:()=>call('brief/settings/linkedin'),enabled:!!data?.available&&!!data.here&&!!data.gmail?.connected,staleTime:3600000});
  const [busy,setBusy]=useState(''),[said,setSaid]=useState<Said>(null);
  const [time,setTime]=useState(''),[language,setLanguage]=useState('en'),[filled,setFilled]=useState(false);
  const [areaName,setAreaName]=useState(''),[areaStake,setAreaStake]=useState('');
  const [changing,setChanging]=useState<Record<string,{name:string;stake:string}>>({});
  const [proposals,setProposals]=useState<Record<string,{sources:Proposed[];ticked:string[];dropped:any[]}>>({});
  const [previews,setPreviews]=useState<Record<string,any>>({});
  const [calendarName,setCalendarName]=useState(''),[calendarAddress,setCalendarAddress]=useState('');
  const [checks,setChecks]=useState<Record<string,{ok:boolean;events_today:number|null;words:string|null}>>({});
  const [notes,setNotes]=useState<Record<string,string>>({});
  useEffect(()=>{if(filled||!data?.available)return;setFilled(true);setTime(data.when?.routine?.time||'07:00');setLanguage(data.language||'en');},[data,filled]);
  if(!data?.available)return null;
  const here=!!data.here,routine=data.when?.routine||null,areas=data.areas||[],sources=data.sources||[];
  const refresh=()=>qc.invalidateQueries({queryKey:['brief-settings']});
  // One action at a time; its answer is said where it was asked.
  const act=async(part:string,work:()=>Promise<string|void>)=>{
    setBusy(part);setSaid(null);
    try{const text=await work();if(text)setSaid({part,text});await refresh();}
    catch(e:any){setSaid({part,text:e.message,error:true});}
    finally{setBusy('');}
  };
  const saveTime=()=>act('when',async()=>{
    if(routine)await call('functions/personal-operation',{type:'routine-change',id:routine.id,calendar:{times:[time],weekdays:routine.weekdays||ALL_DAYS}});
    else await call('notifications',{daily:{enabled:true,time}});
    qc.invalidateQueries({queryKey:['candidate-status']});
    return 'Saved. Your brief comes at '+time+'.';
  });
  const resume=()=>act('when',async()=>{await call('functions/personal-operation',{type:'routine-change',id:routine!.id,paused:false});return 'Your morning brief is on again.';});
  const saveLanguage=()=>act('language',async()=>{await brief({op:'language',language});return 'Saved. Your next brief is written in '+languageName(language)+'.';});
  const addArea=(e:React.FormEvent)=>{e.preventDefault();act('areas',async()=>{const r=await brief({op:'area-save',area:{name:areaName,stake:areaStake}});setAreaName('');setAreaStake('');return 'Added '+r.area.name+'. Press "Find where to look" to choose its sites and searches.';});};
  // An area's name and stake changed in place: its sites, searches and what they collected stay.
  const changeArea=(area:Area)=>act('area:'+area.id,async()=>{const next=changing[area.id];if(!next)return;
    const r=await brief({op:'area-save',area:{id:area.id,name:next.name,stake:next.stake}});
    setChanging(c=>{const left={...c};delete left[area.id];return left;});return 'Saved '+r.area.name+'.';});
  const propose=(area:Area)=>act('propose:'+area.id,async()=>{
    const r=await brief({op:'propose',area:area.id});
    setProposals(p=>({...p,[area.id]:{sources:r.sources,ticked:r.sources.map((s:Proposed)=>s.id),dropped:r.dropped||[]}}));
    return r.sources.length?'Tick what the brief should read, then press "Use these". Nothing is saved before that.':'Nothing was found to propose for '+area.name+'.';
  });
  const preview=(area:Area)=>act('area:'+area.id,async()=>{
    const proposal=proposals[area.id];
    const chosen=proposal?proposal.sources.filter(s=>proposal.ticked.includes(s.id)):undefined;
    const r=await brief({op:'preview',area:area.id,...(chosen?{sources:chosen}:{})});
    setPreviews(p=>({...p,[area.id]:r.preview}));
  });
  const confirm=(area:Area)=>act('area:'+area.id,async()=>{
    const proposal=proposals[area.id];if(!proposal)return;
    await brief({op:'confirm',area:area.id,sources:proposal.sources.filter(s=>proposal.ticked.includes(s.id))});
    setProposals(p=>{const next={...p};delete next[area.id];return next;});
    return 'Saved. The brief reads these from its next collection.';
  });
  const tick=(area:string,id:string,on:boolean)=>setProposals(p=>({...p,[area]:{...p[area],ticked:on?[...p[area].ticked,id]:p[area].ticked.filter(t=>t!==id)}}));
  // The secret address leaves the field before the request goes: it is never shown again or kept in the page.
  const addCalendar=(e:React.FormEvent)=>{e.preventDefault();const url=calendarAddress,label=calendarName;setCalendarAddress('');
    act('calendars',async()=>{const r=await brief({op:'calendar-add',label,url});setCalendarName('');
      return 'Added '+r.calendar.label+(r.calendar.events!=null?': its address answered with a calendar of '+r.calendar.events+' events.':'.');});};
  const check=(source:Source)=>act('calendar:'+source.id,async()=>{const r=await brief({op:'calendar-check',id:source.id});setChecks(c=>({...c,[source.id]:r}));});
  const sendNow=()=>act('send',async()=>{const r=await brief({op:'send-now'});
    return 'Your brief is being written now. It reads your sources first, so it takes a few minutes. Look for it '+(r.delivery==='telegram'?'in Telegram.':'in your notebook, in the folder From your routines.');});
  const connectGmail=()=>act('gmail',async()=>(await brief({op:'gmail-connect'})).words);
  const calendars=sources.filter(s=>s.kind==='calendar');
  const areaOf=(id:string|null)=>areas.find(a=>a.id===id);
  const searchesOf=(area:Area)=>{const proposal=proposals[area.id];return proposal?proposal.sources.filter(s=>s.kind==='search'&&proposal.ticked.includes(s.id)).length:sources.filter(s=>s.area===area.id&&s.kind==='search'&&s.enabled).length;};
  const times=data.setup_times||{gmail_app_password_minutes:null,calendar_link_minutes:null,telegram_qr_minutes:null};
  const steps=[['Making a Gmail app password',times.gmail_app_password_minutes],['Copying a calendar\'s secret address',times.calendar_link_minutes],['Connecting Telegram by QR code',times.telegram_qr_minutes]].filter(([,n])=>n!=null) as [string,number][];
  const elsewhere=data.owner?'the computer named "'+data.owner+'"':'another computer';
  // Where a calendar's secret address goes when it is removed: at once where it is kept, else at that computer's next collection.
  const addressGoes=(c:Source)=>c.link_here===false?'Its secret address is kept on '+(here?'another computer':elsewhere)+' and is deleted there at that computer\'s next collection.':'Its secret address on this computer is deleted with it.';
  const calendarGoes=(c:Source)=>'Everything collected from it is deleted at once. '+addressGoes(c);
  return <section id="morning-brief" className="border rounded p-4 space-y-6" aria-labelledby="morning-brief-title">
    <h2 id="morning-brief-title" className="text-xl">Morning brief</h2>
    <p>Every morning Godspeed reads your sources and writes you one brief: what needs you today, what changed in the areas you follow, and your day.</p>
    {!here&&<p className="border rounded p-3">Your brief is written on {elsewhere}. Its hour, Gmail and calendars are set in Settings on that computer, because they are read there: a calendar's secret address stays locked on the computer that reads it.</p>}

    <div className="space-y-2"><h3 className="text-lg">When</h3>
      {here&&routine&&!(routine.times?.length||routine.time)?<p>Your brief runs on its own rhythm, not at an hour of the day.{routine.paused?' It is paused now.':''} Choose an hour to have it every morning.</p>
        :here&&routine?<p>Your brief comes {daysWords(routine.weekdays)} at <strong>{(routine.times||[routine.time]).join(', ')}</strong>, {data.when?.zone||'your'} time.{routine.paused?' It is paused now.':''}</p>
        :here?<p>Your morning brief is not set up on this computer yet. Choose its hour to start it.</p>
        :<p>Its hour is set on {elsewhere}.</p>}
      {data.when?.zone&&<p className="text-sm text-muted-foreground">That is the time zone your mission control uses, {data.when.zone}. To change it, tell your assistant the city you live in now, for example "I live in Lisbon now".</p>}
      {here&&<div className="flex flex-wrap gap-2 items-end">
        <div><label className="block" htmlFor="brief-time">Time of your brief</label><Input id="brief-time" type="time" required className="w-36" value={time} onChange={e=>setTime(e.target.value)}/></div>
        <Button type="button" className="min-h-11" disabled={!!busy||!time} onClick={saveTime}>{routine?'Use this time':'Start my morning brief'}</Button>
        {routine?.paused&&<Button type="button" variant="outline" className="min-h-11" disabled={!!busy} onClick={resume}>Switch it on again</Button>}
      </div>}
      <Say said={said} part="when"/>
    </div>

    <div className="space-y-2"><h3 className="text-lg">Language</h3>
      <div className="flex flex-wrap gap-2 items-end">
        <div><label className="block" htmlFor="brief-language">Language of your brief</label>
          <select id="brief-language" className="block border bg-background p-2 min-h-11" value={language} onChange={e=>setLanguage(e.target.value)}>{BRIEF_LANGUAGES.map(([code,name])=><option key={code} value={code} lang={code}>{name}</option>)}</select></div>
        <Button type="button" className="min-h-11" disabled={!!busy} onClick={saveLanguage}>Save the language</Button>
      </div>
      <Say said={said} part="language"/>
    </div>

    <div className="space-y-3"><h3 className="text-lg">Your areas</h3>
      <p>The parts of the world you follow, and what is at stake for you in each, in your own words. Godspeed proposes where to look, and you choose.</p>
      {areas.map(area=>{const proposal=proposals[area.id],shown=previews[area.id],working=busy==='area:'+area.id&&!changing[area.id],asking=busy==='propose:'+area.id,edit=changing[area.id],searches=searchesOf(area),wait=Math.max(1,searches)*(data.search_seconds||20);
        return <article key={area.id} className="border-t pt-3 space-y-2" aria-label={area.name}>
          <p className="font-medium">{area.name}</p>
          {area.stake?<p>At stake for you: {area.stake}</p>:<p className="text-sm text-muted-foreground">No stake written yet.</p>}
          <p className="text-sm text-muted-foreground">Searched in {area.languages.map(languageName).join(', ')}. {sources.filter(s=>s.area===area.id).length} sites and searches chosen.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={!!busy} aria-label={'Change the area '+area.name} onClick={()=>setChanging(c=>({...c,[area.id]:{name:area.name,stake:area.stake||''}}))}>Change</Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={!!busy} onClick={()=>propose(area)}>Find where to look</Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={!!busy} onClick={()=>preview(area)}>Preview recent news</Button>
            <Remove name={'the area '+area.name} busy={!!busy} what={'Remove the area '+area.name+'? Its sites and searches go with it, and everything collected from them is deleted at once.'}
              onRemove={()=>act('areas',async()=>{await brief({op:'area-remove',area:area.id});return 'Removed '+area.name+' and everything collected for it.';})}/>
          </div>
          {edit&&<form className="space-y-2" aria-label={'Change the area '+area.name} onSubmit={e=>{e.preventDefault();changeArea(area);}}>
            <div><label className="block" htmlFor={'brief-area-name-'+area.id}>{'New name for '+area.name}</label><Input id={'brief-area-name-'+area.id} required maxLength={80} value={edit.name} onChange={e=>setChanging(c=>({...c,[area.id]:{...c[area.id],name:e.target.value}}))}/></div>
            <div><label className="block" htmlFor={'brief-area-stake-'+area.id}>{'What is at stake for you in '+area.name}</label><Input id={'brief-area-stake-'+area.id} maxLength={300} value={edit.stake} onChange={e=>setChanging(c=>({...c,[area.id]:{...c[area.id],stake:e.target.value}}))}/></div>
            <p className="text-sm text-muted-foreground">Its sites, searches and what they collected stay.</p>
            <div className="flex gap-2"><Button className="min-h-11" disabled={!!busy}>{'Save '+area.name}</Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={()=>setChanging(c=>{const left={...c};delete left[area.id];return left;})}>Keep it as it is</Button></div>
          </form>}
          {asking&&<p role="status" className="flex gap-2 items-center"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true"/>Asking your AI where to look for {area.name}. This can take a minute. Keep this page open.</p>}
          {working&&<p role="status" className="flex gap-2 items-center"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true"/>Working on {area.name}. Each search takes about {data.search_seconds||20} seconds, so this can take about {wait<90?wait+' seconds':Math.ceil(wait/60)+' minutes'}. Keep this page open.</p>}
          {proposal&&<div className="space-y-1">
            <p>Proposed for {area.name}:</p>
            {proposal.sources.map(s=>{const id='brief-proposed-'+area.id+'-'+s.id;return <div key={s.id} className="flex gap-2 items-center">
              <input id={id} type="checkbox" className="h-5 w-5" checked={proposal.ticked.includes(s.id)} onChange={e=>tick(area.id,s.id,e.target.checked)}/>
              <label htmlFor={id}>{s.kind==='feed'?'Read '+s.label+(s.site?' ('+hostOf(s.site)+')':'')+(s.maker?', the maker\'s own news':''):'Search for "'+s.query+'" in '+languageName(s.lang)}</label></div>;})}
            {proposal.dropped.length>0&&<p className="text-sm text-muted-foreground">Left out: {proposal.dropped.map((d:any)=>(d.url?hostOf(d.url):'"'+d.query+'"')+', '+(DROPPED[d.reason]||DROPPED.failed)).join('; ')}.</p>}
            <Button type="button" className="min-h-11" disabled={!!busy||!proposal.ticked.length} onClick={()=>confirm(area)}>Use these</Button>
          </div>}
          {shown&&<div className="space-y-1">
            <p>News published since {showDate(shown.day,'day')}:</p>
            {shown.stories?.length?<ul className="list-disc ml-6">{shown.stories.map((s:any)=><li key={s.key}>{s.title}{s.links?.length?<> ({s.links.map((l:any,i:number)=><span key={l.link||i}>{i>0?', ':''}<a className="underline" href={l.link} target="_blank" rel="noreferrer">{l.outlet}</a></span>)})</>:null}</li>)}</ul>
              :<p>{shown.coverage==='partial'?'No dated news could be verified for '+area.name+'.':'No dated news was found for '+area.name+'.'}</p>}
            {shown.unverified_sources?.length>0&&<p className="text-sm text-muted-foreground">Publication dates could not be verified for results from {shown.unverified_sources.join(', ')}.</p>}
            {shown.errors?.length>0&&<p className="text-sm text-muted-foreground">Could not be read: {shown.errors.map((e:any)=>e.label).join(', ')}.</p>}
          </div>}
          <Say said={said} part={'area:'+area.id}/>
          <Say said={said} part={'propose:'+area.id}/>
        </article>;})}
      <form className="border-t pt-3 space-y-2" onSubmit={addArea} aria-label="Add an area">
        <div><label className="block" htmlFor="brief-area-name">Name of the area</label><Input id="brief-area-name" required maxLength={80} placeholder="Personal AI" value={areaName} onChange={e=>setAreaName(e.target.value)}/></div>
        <div><label className="block" htmlFor="brief-area-stake">What is at stake for you there</label><Input id="brief-area-stake" maxLength={300} placeholder="I build a product in it and want to be heard on the subject." value={areaStake} onChange={e=>setAreaStake(e.target.value)}/></div>
        <Button className="min-h-11" disabled={!!busy}>Add this area</Button>
      </form>
      <Say said={said} part="areas"/>
    </div>

    <div className="space-y-2"><h3 className="text-lg">Gmail</h3>
      {!here?<p>Gmail is read on {elsewhere}, so it is connected there.</p>
        :data.gmail?.connected?<>
          <p>Connected as <strong>{data.gmail.address}</strong>. The brief reads its inbox, and LinkedIn's emails in it.</p>
          {linkedin.isLoading?<p role="status">Counting LinkedIn's emails…</p>
            :linkedin.data?.count>0?<p>LinkedIn sent this mailbox {linkedin.data.count} {linkedin.data.count===1?'email':'emails'} in the last {linkedin.data.days} days.</p>
            :linkedin.data?.count===0?<p>LinkedIn sent this mailbox no email in the last {linkedin.data.days} days, so the brief has nothing from LinkedIn here. LinkedIn writes to the address your LinkedIn account uses.</p>
            :linkedin.data?.error?<p>{linkedin.data.error}</p>:null}
        </>
        :data.gmail?.window?<>
          <p>Your brief can read your Gmail inbox. A window opens on this computer, where you make an app password on Google's page and type it. It never passes through this page.</p>
          <Button type="button" className="min-h-11" disabled={!!busy} onClick={connectGmail}>Connect Gmail</Button>
        </>
        :<p>Your brief can read your Gmail inbox. This computer has no screen for the window that takes your app password, so ask your assistant "Connect Gmail for me".</p>}
      <Say said={said} part="gmail"/>
    </div>

    <div className="space-y-2"><h3 className="text-lg">Calendars</h3>
      {calendars.map(c=>{const checked=checks[c.id];return <div key={c.id} className="border-t pt-2 space-y-1">
        <p className="font-medium">{c.label}</p>
        {c.link_here===false?<p>Its secret address is kept on another computer, so this computer cannot read it.</p>
          :checked?<p>{checked.ok?'Its address answered just now: '+(checked.events_today===1?'1 event':checked.events_today+' events')+' today.':checked.words}</p>
          :c.last?.today?<p>{c.last.ok?'Its address answered today.':c.last.words}</p>
          :<p className="text-sm text-muted-foreground">Not read yet today.</p>}
        <div className="flex gap-2 flex-wrap">
          {c.link_here!==false&&<Button type="button" variant="outline" className="min-h-11" disabled={!!busy} aria-label={'Check '+c.label+' now'} onClick={()=>check(c)}>Check now</Button>}
          <Remove name={'the calendar '+c.label} busy={!!busy} what={'Remove the calendar '+c.label+'? '+calendarGoes(c)}
            onRemove={()=>act('calendars',async()=>{await brief({op:'calendar-remove',id:c.id});return 'Removed '+c.label+' and everything collected from it.';})}/>
        </div>
        <Say said={said} part={'calendar:'+c.id}/>
      </div>;})}
      {here?<form className="border-t pt-3 space-y-2" onSubmit={addCalendar} aria-label="Add a calendar">
        <p>A calendar is read by its secret address in iCal format, which your calendar's settings show. <a className="underline" href={GOOGLE_SECRET_ADDRESS} target="_blank" rel="noreferrer">Where Google Calendar shows it</a>. The address is sent to this computer once, kept locked here and never shown again.</p>
        <div><label className="block" htmlFor="brief-calendar-name">Name of the calendar</label><Input id="brief-calendar-name" required maxLength={80} placeholder="Work" value={calendarName} onChange={e=>setCalendarName(e.target.value)}/></div>
        <div><label className="block" htmlFor="brief-calendar-address">Secret address in iCal format</label><Input id="brief-calendar-address" required autoComplete="off" spellCheck={false} inputMode="url" value={calendarAddress} onChange={e=>setCalendarAddress(e.target.value)}/></div>
        <Button className="min-h-11" disabled={!!busy}>{busy==='calendars'?<><Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true"/>Checking the address…</>:'Add a calendar'}</Button>
      </form>:<p>Calendars are added in Settings on {elsewhere}.</p>}
      <Say said={said} part="calendars"/>
    </div>

    <div className="space-y-2"><h3 className="text-lg">Every source</h3>
      <p>What the brief reads, each with one sentence of yours that the brief keeps in mind, like "Only work meetings matter here".</p>
      {sources.filter(s=>s.kind!=='observed-state').map(s=>{const area=areaOf(s.area),name=s.kind==='search'?'the search "'+(s.query||s.label)+'"'+(s.lang?' in '+languageName(s.lang):''):s.label,noteId='brief-note-'+s.id,onId='brief-on-'+s.id;
        return <div key={s.id} className="border-t pt-2 space-y-1">
          <p className="font-medium">{s.kind==='search'?'Search for "'+(s.query||s.label)+'"'+(s.lang?' in '+languageName(s.lang):''):s.label}{s.kind==='feed'&&s.site?' ('+s.site+')':''}</p>
          <p className="text-sm text-muted-foreground">{KIND_NAMES[s.kind]||s.kind}{area?', for '+area.name:''}.{s.last?.today?(s.last.ok?' Read today'+(s.last.count!=null?': '+s.last.count+' found.':'.'):' Not read today: '+(s.last.words||'it failed.')):''}</p>
          <div className="flex gap-2 items-center"><input id={onId} type="checkbox" className="h-5 w-5" checked={s.enabled} disabled={!!busy}
            onChange={e=>act('source:'+s.id,async()=>{await brief({op:'source-switch',id:s.id,enabled:e.target.checked});})}/><label htmlFor={onId}>{'Read '+name}</label></div>
          <div className="flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-[16rem]"><label className="block" htmlFor={noteId}>{'Your sentence for '+name}</label>
              <Input id={noteId} maxLength={300} value={notes[s.id]??s.note??''} onChange={e=>setNotes(n=>({...n,[s.id]:e.target.value}))}/></div>
            <Button type="button" variant="outline" className="min-h-11" disabled={!!busy} aria-label={'Save the sentence for '+name}
              onClick={()=>act('source:'+s.id,async()=>{await brief({op:'source-note',id:s.id,note:notes[s.id]??s.note??''});setNotes(n=>{const next={...n};delete next[s.id];return next;});return 'Saved.';})}>Save</Button>
            {s.kind!=='watch'&&<Remove name={name} busy={!!busy} what={'Remove '+name+' from your brief? Everything collected from it is deleted at once.'+(s.kind==='calendar'?' '+addressGoes(s):s.kind==='mail'||s.kind==='linkedin'?' Gmail stays connected for your assistant.':'')}
              onRemove={()=>act('source:'+s.id,async()=>{await brief({op:'source-remove',id:s.id});return 'Removed.';})}/>}
          </div>
          <Say said={said} part={'source:'+s.id}/>
        </div>;})}
    </div>

    {data.observed_state&&<div className="space-y-2"><h3 className="text-lg">The observed state of the world</h3>
      <p>One line a day from <a className="underline" href={data.observed_state.link} target="_blank" rel="noreferrer">{data.observed_state.site}</a>, by {data.observed_state.author}: whether air traffic, the internet or large earthquakes are out of their normal range today. The brief prints it exactly as the site builds it, with its link. Off unless you switch it on; it sends nothing about you.</p>
      <div className="flex gap-2 items-center"><input id="brief-observed-state" type="checkbox" className="h-5 w-5" checked={data.observed_state.on} disabled={!!busy}
        onChange={e=>{const on=e.target.checked;act('observed-state',async()=>{await brief({op:'observed-state',on});return on?'Switched on. Your next brief ends with the line.':'Switched off.';});}}/><label htmlFor="brief-observed-state">Put the observed state of the world in my brief</label></div>
      <Say said={said} part="observed-state"/>
    </div>}

    {steps.length>0&&<div className="space-y-2"><h3 className="text-lg">How long each step takes</h3>
      <table className="text-sm"><thead><tr><th className="text-left pr-6">Step</th><th className="text-left">About</th></tr></thead>
        <tbody>{steps.map(([step,n])=><tr key={step}><td className="pr-6">{step}</td><td>{minutes(n)}</td></tr>)}</tbody></table>
    </div>}

    <div className="space-y-2">
      <Button type="button" className="min-h-11" disabled={!!busy||!here} onClick={sendNow}>{busy==='send'?<><Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true"/>Starting…</>:'Send me a brief now'}</Button>
      {!here&&<p className="text-sm text-muted-foreground">A brief is sent now from Settings on {elsewhere}.</p>}
      <Say said={said} part="send"/>
    </div>
  </section>;
}
