import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';

// Settings > Stickers (2.0.0-beta.45.3, ticket 03; notebook/core/sticker-settings.mjs). The assistant
// sends a sticker with some of its messages in Telegram: here the owner picks which set, or none. A
// choice is saved at once into the sticker plugin's own settings in Hermes' config.yaml. Shown only
// where Telegram is connected, since a sticker is sent there and nowhere else.
type Set={id:string;label:string;words:string};
export type StickerStatus={available:boolean;choice?:'speedy'|'bit'|'mochi'|'off'|'own';set?:string;sets?:Set[]};
async function call(route:string,body?:unknown){const r=await fetch('/api/'+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw new Error(data.error);return data;}

export function Stickers(){
  const qc=useQueryClient();
  const status=useQuery({queryKey:['stickers'],queryFn:()=>call('stickers') as Promise<StickerStatus>});
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState('');
  const data=status.data;
  if(!data?.available||!data.sets)return null;
  const choose=async(choice:string)=>{setBusy(true);setError('');setDone('');
    try{const saved=await call('stickers',{choice}) as StickerStatus;qc.setQueryData(['stickers'],saved);
      setDone(saved.choice==='off'?'Stickers are off. Your assistant answers with words only.':'Saved. '+(data.sets!.find(s=>s.id===saved.choice)?.label||'')+' stickers come with your next message.');
    }catch(err:any){setError(err.message);}finally{setBusy(false);}};
  return <section id="stickers" className="border rounded p-4 space-y-3" aria-labelledby="stickers-title">
    <h2 id="stickers-title" className="text-xl">Stickers</h2>
    <p>In Telegram your assistant sends a sticker with some of its messages: when a job you asked for is finished, with your morning brief, and when it needs your yes or no.</p>
    <div role="radiogroup" aria-label="Stickers" className="space-y-2">
      {data.sets.map(set=><label key={set.id} className="flex gap-2 items-start">
        <input type="radio" name="stickers" className="mt-1.5" value={set.id} checked={data.choice===set.id} disabled={busy} onChange={()=>choose(set.id)}/>
        <span><strong>{set.label}</strong>{set.id==='speedy'?' (the default)':''}<br/><span className="text-sm text-muted-foreground">{set.words}</span></span>
      </label>)}
    </div>
    {data.choice==='own'&&<p>Your assistant uses a sticker set you chose in Hermes yourself ({data.set}). Pick one above to use it instead.</p>}
    {done&&<p role="status">{done}</p>}
    {error&&<p role="alert" className="text-red-500">{error}</p>}
  </section>;
}
