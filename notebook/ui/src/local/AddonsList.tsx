import {localRequest} from '@/lib/local-request';
import {plainTitle} from '../../../shared/plain-title.mjs';
import {useEffect,useState} from 'react';
import {addonLinkPath,announceAddonChange} from '@/lib/addon-pages';
// Settings > Add-ons: the add-ons Godspeed ships a list of (third-party/addons/catalog.json), each
// with one line on what it does, whether it is added, and the Add and Remove buttons, which is the same path
// as asking the assistant (core/addons-install.mjs). A private add-on's GitHub sign-in is followed
// here as a link and a short code; nothing else is asked.
const call=localRequest;
const active=(s:any)=>s&&['signing_in','checking'].includes(s.state);
export function AddonsList({onError}:{onError?:(message:string)=>void}){
  const [addons,setAddons]=useState<any[]>([]),[signIn,setSignIn]=useState<any>(null),[working,setWorking]=useState(''),[said,setSaid]=useState(''),[asking,setAsking]=useState(''),[problem,setProblem]=useState<{id:string,text:string}|null>(null);
  // An error is said beside the add-on it came from (28 December 2026), not at the top of the page.
  const fail=(id:string,error:any)=>{setProblem({id,text:String(error?.message||'It did not work. Try again.')});onError?.('');};
  const load=async()=>{try{setAddons((await call('addons')).addons||[]);}catch(error:any){fail('',error);}};
  useEffect(()=>{void load();},[]);
  useEffect(()=>{
    if(!active(signIn))return;
    const timer=setInterval(async()=>{try{const next=(await call('sync/sign-in')).signIn;setSignIn(next);if(!active(next)){setSaid(next.state==='failed'?next.message:'');announceAddonChange();await load();}}catch(error:any){fail('',error);setSignIn(null);}},2000);
    return ()=>clearInterval(timer);
  },[signIn?.state]);
  const add=async(id:string)=>{setWorking(id);setSaid('');setSignIn(null);setProblem(null);try{const r=await call('addons/add',{addon:id});if(r.state==='signing_in')setSignIn(r.signIn);else setSaid(r.message);if(r.state==='added')announceAddonChange();await load();}catch(error:any){fail(id,error);}finally{setWorking('');}};
  const remove=async(id:string,data:'keep'|'delete')=>{setAsking('');setWorking(id);setSaid('');setProblem(null);try{const r=await call('addons/remove',{addon:id,data});setSaid(r.message);if(r.state==='removed')announceAddonChange();await load();}catch(error:any){fail(id,error);}finally{setWorking('');}};
  return <section id="add-ons" className="border rounded p-4 space-y-3"><h2 className="text-xl">Add-ons</h2>
    <ul className="space-y-2">{addons.map(a=><li key={a.id} className="flex items-center gap-3 flex-wrap"><span><strong>{a.byAddress?plainTitle(a.name,a.id):a.name}</strong>: {a.description} <em>{a.added?'Added':'Not added'}</em>{a.page&&/^[a-z0-9-]+$/.test(a.id)&&<> <a className="underline" href={addonLinkPath(a.id)} target="_blank" rel="noreferrer">{plainTitle(a.page.title,a.id)}</a></>}{!a.added&&a.message&&<> {a.message}</>}{a.pagesError&&<> {a.pagesError}</>}</span>{!a.byAddress&&<button className="border p-2" disabled={Boolean(working)||active(signIn)||a.busy} onClick={()=>add(a.id)}>{a.added?'Update':'Add'}<span className="sr-only"> {a.name}</span></button>}
      {a.removable&&a.installed&&(asking===a.id
        ?<span role="group" aria-label={'Remove '+a.name} className="flex gap-2 items-center"><span>Keep what {a.name} made, or delete it too?</span>
          <button className="border p-2" autoFocus onClick={()=>remove(a.id,'keep')}>Keep what it made</button>
          <button className="border p-2" onClick={()=>remove(a.id,'delete')}>Delete it too</button>
          <button className="border p-2" onClick={()=>setAsking('')}>Cancel</button></span>
        :<button className="border p-2" disabled={Boolean(working)||active(signIn)||a.busy} onClick={()=>setAsking(a.id)}>Remove<span className="sr-only"> {a.name}</span></button>)}</li>)}</ul>
    {problem&&<p role="alert" className="text-red-400">{problem.id?addons.find(a=>a.id===problem.id)?.name+': ':''}{problem.text}</p>}
    {working&&<p role="status">Working...</p>}
    {said&&<p role="status">{said}</p>}
    {signIn&&signIn.state!=='idle'&&<div role="status" className="space-y-2"><p>{signIn.message}</p>
      {signIn.code&&active(signIn)&&<p className="text-2xl font-mono tracking-widest">{signIn.code}</p>}
      {signIn.url&&active(signIn)&&<a className="underline" href={signIn.url} target="_blank" rel="noreferrer">Open GitHub's sign-in page</a>}</div>}
  </section>;
}
