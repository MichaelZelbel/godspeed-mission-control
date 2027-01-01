import fs from 'node:fs';
import {fileURLToPath} from 'node:url';

const file=fileURLToPath(new URL('./prompt-machine-openers.json',import.meta.url));
const openers=JSON.parse(fs.readFileSync(file,'utf8'));
export const MACHINE_BANNER=new RegExp(openers.machine_banner);
// An assistant's own program also writes in the person's place: a stop hook's feedback, the summary of a
// conversation that ran out of room, the text of a skill, a finished task. Nobody said those words. But the
// person's own can stand behind them: what they typed after a slash command, or the request a system note
// interrupted. The data above says how each such text begins and after what the person's words follow:
//   then_after_last  after the last of these; without one nothing was typed
//   then_after       after the first of these that is there (a bracket: the one that closes the first)
//   neither          nothing of the person's ever follows
export const PROGRAM_OPENERS=openers.program_openers;
function closingBracket(text){
 let deep=0;for(let i=0;i<text.length;i++){if(text[i]==='[')deep++;else if(text[i]===']'&&--deep===0)return i;}
 return -1;
}
// What the person wrote in a text that stands in their place.
export function personsWords(text){
 for(let rest=String(text||'');;){
  const start=rest.trimStart(),opener=PROGRAM_OPENERS.find(o=>start.startsWith(o.begins));
  if(!opener)return rest;
  const {then_after_last:last,then_after:ends}=opener;
  if(last){const at=start.lastIndexOf(last);rest=at<0?'':start.slice(at+last.length);continue;}
  if(!ends)return '';
  const [end,at]=ends.map(end=>[end,end===']'?closingBracket(start):start.indexOf(end)]).find(([,at])=>at>=0)||[];
  // An end that is missing: this is not the text the program writes, so all of it is read.
  if(!end)return rest;
  rest=start.slice(at+end.length);
 }
}
