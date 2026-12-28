import {localRequest} from '@/lib/local-request';
import {useEffect,useState} from 'react';
import {MEDIA_CARRY_MAX_MB} from '../../../shared/media-limits.mjs';
// Settings > Sync and schedule ownership > Private GitHub repository. When this computer is not
// signed in to GitHub yet, the server starts a GitHub sign-in (core/sync/github-sign-in.mjs) and
// this form says what is happening, shows a one-time code when there is one, and follows the
// sign-in until the private repository has been checked again (8 October 2026).
const call=localRequest;
const active=(s:any)=>s&&['signing_in','checking'].includes(s.state);
export function RecordSyncForm({onChange}:{onError?:(message:string)=>void;onChange:()=>void}){
  const [remote,setRemote]=useState(''),[signIn,setSignIn]=useState<any>(null),[sending,setSending]=useState(false),[problem,setProblem]=useState(''),[done,setDone]=useState('');
  useEffect(()=>{
    if(!active(signIn))return;
    const timer=setInterval(async()=>{try{const next=(await call('sync/sign-in')).signIn;setSignIn(next);if(!active(next))onChange();}catch{}},2000);
    return ()=>clearInterval(timer);
  },[signIn?.state]);
  // The result is said beside the button (28 December 2026), not at the top of a very long page.
  const connect=async(e:any)=>{e.preventDefault();if(sending)return;setSending(true);setSignIn(null);setProblem('');setDone('');try{const r=await call('sync/configure',{url:remote});setSignIn(r.signIn||null);if(!r.signIn)setDone('Saved. Records sync every minute.');onChange();}catch(error:any){setProblem(error.message);}finally{setSending(false);}};
  return <form className="space-y-3" onSubmit={connect}>
    <label>Private GitHub repository<input className="block w-full bg-background border p-2" value={remote} onChange={e=>setRemote(e.target.value)} required/></label>
    <p>If this computer is not signed in to GitHub yet, a GitHub sign-in page opens in your browser the first time. Records sync every minute. Pictures and PDFs up to {MEDIA_CARRY_MAX_MB} MB are copied into notebook/_media/ and included in private Git sync. Keys, search databases and larger media stay outside Git.</p>
    <button className="border p-2" disabled={sending||active(signIn)}>Connect record sync</button>{sending&&<span role="status" className="ml-2 text-sm">Working...</span>}{done&&<span role="status" className="ml-2 text-sm">{done}</span>}{problem&&<span role="alert" className="ml-2 text-sm text-red-400">{problem}</span>}
    {signIn&&signIn.state!=='idle'&&<div role="status" className="space-y-2">
      <p className={signIn.state==='failed'?'text-red-400':undefined}>{signIn.message}</p>
      {signIn.code&&active(signIn)&&<p className="text-2xl font-mono tracking-widest">{signIn.code}</p>}
      {signIn.url&&active(signIn)&&<a className="underline" href={signIn.url} target="_blank" rel="noreferrer">Open GitHub's sign-in page</a>}
    </div>}
  </form>;
}
