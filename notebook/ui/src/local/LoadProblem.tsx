// WHAT A SETTINGS SECTION SAYS WHEN ITS STATUS COULD NOT BE READ (28 December 2026). Several sections
// vanished, or stayed switched off with their fields disabled, without a word, so a person could not
// tell a broken connection from a feature that is not there. One sentence and one button, the same in
// every section.
export function LoadProblem({what,query}:{what:string;query:{isError:boolean;refetch:()=>unknown;isFetching?:boolean}}){
  if(!query.isError)return null;
  return <p role="alert" className="text-red-400">{what} could not be read. <button type="button" className="underline" disabled={query.isFetching} onClick={()=>{void query.refetch();}}>Try again</button></p>;
}
