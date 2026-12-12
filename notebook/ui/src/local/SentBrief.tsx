import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Card,CardHeader,CardTitle,CardContent} from '@/components/ui/card';
import {Button} from '@/components/ui/button';
import {Newspaper} from 'lucide-react';
import {showDate} from '@/lib/local-date';

// Your morning brief, as it was sent (2.0.0-beta.44). It is kept on this computer only, never synced
// and never in a note (core/brief-sent.mjs), so this is where you read it again: today's, and the
// days kept (the last 30). Nothing here when none is kept yet, and nothing breaks when the server
// has none to give. A brief that could not be written is the one sentence that says why (failed), and
// one that did not reach you carries the line that says so (notice), above it (ticket 17).
type Brief={day:string,text:string,created_at?:string,failed?:boolean,notice?:string};
async function read(url:string):Promise<any>{
 try{const r=await fetch(url);if(!r.ok)return null;return await r.json();}catch{return null;}
}
const when=(day:string)=>showDate(day,'day');
export function SentBrief(){
 const [day,setDay]=useState<string|null>(null);
 const days=useQuery({queryKey:['brief-sent-days'],queryFn:()=>read('/api/brief/sent/days')});
 const brief=useQuery({queryKey:['brief-sent',day],queryFn:()=>read('/api/brief/sent'+(day?'?day='+encodeURIComponent(day):''))});
 const kept:{day:string}[]=Array.isArray(days.data?.days)?days.data.days.filter((d:any)=>typeof d?.day==='string'):[];
 const shown:Brief|null=typeof brief.data?.text==='string'&&typeof brief.data?.day==='string'?brief.data:null;
 if(!shown&&!kept.length)return null;
 const today=typeof days.data?.today==='string'?days.data.today:null;
 return <Card aria-labelledby="sent-brief-title"><CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle id="sent-brief-title" className="text-sm font-medium">{shown&&shown.day!==today?'Your morning brief, '+when(shown.day):'Your morning brief'}</CardTitle><Newspaper className="h-4 w-4 text-muted-foreground" aria-hidden="true"/></CardHeader>
  <CardContent className="space-y-3">
   {shown&&typeof shown.notice==='string'&&shown.notice&&<p role="status" data-testid="sent-brief-notice" className="text-sm font-medium">{shown.notice}</p>}
   {shown?<p data-testid="sent-brief" className={'whitespace-pre-wrap text-sm'+(shown.failed?' font-medium':'')}>{shown.text}</p>:<p className="text-sm text-muted-foreground">No brief is kept for this day.</p>}
   <p className="text-xs text-muted-foreground">Kept on this computer only, for 30 days. It is deleted sooner when you disconnect a source it used.</p>
   {kept.length>0&&<nav aria-label="Earlier briefs" className="flex flex-wrap gap-2">{kept.map(d=><Button key={d.day} variant={(day??today)===d.day?'secondary':'outline'} size="sm" onClick={()=>setDay(d.day===today?null:d.day)}>{when(d.day)}</Button>)}</nav>}
  </CardContent></Card>;
}
