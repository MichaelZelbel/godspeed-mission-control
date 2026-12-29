import {useRef,useState,type ButtonHTMLAttributes,type ReactNode} from 'react';

// ONE BUTTON THAT SAYS WHAT HAPPENED, BESIDE ITSELF (28 December 2026). Settings is one very long page,
// and a failed press showed its error in one place at the top, far from the button, so most buttons
// seemed to do nothing. A press now shows that it is working, then "Done", or the error, right next
// to the button; and a second press while it works does nothing, so nothing is saved twice.
//
//   run   an async function that throws an Error with a sentence a person can read when it fails
export type ActionState={busy:boolean,done:string,error:string};
export function useAction(){
  const [state,setState]=useState<ActionState>({busy:false,done:'',error:''});
  const running=useRef(false);
  // The lock is a ref, not the state: two clicks in one moment both see an old state.
  async function run(task:()=>Promise<unknown>,doneText='Done.'):Promise<boolean>{
    if(running.current)return false;
    running.current=true;setState({busy:true,done:'',error:''});
    try{await task();setState({busy:false,done:doneText,error:''});return true;}
    catch(error:any){setState({busy:false,done:'',error:String(error?.message||'It did not work. Try again.')});return false;}
    finally{running.current=false;}
  }
  return {...state,run};
}
// What a press came to, beside the control.
export function ActionNote({action}:{action:ActionState}){
  return <>{action.busy&&<span role="status" className="ml-2 text-sm text-muted-foreground">Working...</span>}
    {action.done&&<span role="status" className="ml-2 text-sm">{action.done}</span>}
    {action.error&&<span role="alert" className="ml-2 text-sm text-red-400">{action.error}</span>}</>;
}
type Props=Omit<ButtonHTMLAttributes<HTMLButtonElement>,'onClick'>&{run:()=>Promise<unknown>,doneText?:string,children:ReactNode};
export function ActionButton({run,doneText,children,disabled,...rest}:Props){
  const action=useAction();
  return <><button type="button" {...rest} disabled={disabled||action.busy} onClick={()=>{void action.run(run,doneText);}}>{children}</button><ActionNote action={action}/></>;
}
