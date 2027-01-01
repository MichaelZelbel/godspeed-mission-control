import fs from 'node:fs';
import {fileURLToPath} from 'node:url';

const file=fileURLToPath(new URL('./prompt-machine-openers.json',import.meta.url));
const openers=JSON.parse(fs.readFileSync(file,'utf8'));
export const MACHINE_BANNER=new RegExp(openers.machine_banner);
// An assistant's own program also writes in the person's place: a stop hook's feedback, the summary of a
// conversation that ran out of room, the text of a skill, a finished task, the file that is open beside the chat.
// Nobody said those words. But the person's own can stand behind them: what they typed after a slash command, or the
// request a system note interrupted. The data above says how each such text begins and after what the person's
// words follow. The collector (mc-prompt-archive, persons_words) goes by the same data, step for step:
//   program_tags     <tag ...> up to </tag>; without the closing one it is not the program's
//   their_tags       taken out wherever it stands: a tag around what was typed or pasted (that is kept), and the lines
//                    Hermes puts under the words when a picture came with them, with our own notes behind those
//   program_openers  then_after_last  after the last of these; without one nothing was typed
//                    then_after       after the first of these that is there (a bracket: the one that closes the first)
//                    until            and up to here
//                    typed            a slash command as it was typed; of an answer to the assistant's question, the answer
//                    none of them     nothing of the person's ever follows
// Whatever is not in there is read as the person's words.
export const PROGRAM_OPENERS=openers.program_openers,PROGRAM_TAGS=openers.program_tags;
const PROGRAM_TAG=new RegExp('^<('+PROGRAM_TAGS.join('|')+')(?=[\\s>])[^>]*>'),THEIR_TAGS=new RegExp(openers.their_tags,'g');
function closingBracket(text){
 let deep=0;for(let i=0;i<text.length;i++){if(text[i]==='[')deep++;else if(text[i]===']'&&--deep===0)return i;}
 return -1;
}
const between=(text,at,from,to)=>at<0?'':text.slice(at+from.length).split(to)[0].trim();
const inside=(text,tag)=>between(text,text.indexOf('<'+tag+'>'),'<'+tag+'>','</'+tag+'>');
const command=(name,words)=>['/'+name.replace(/^\//,''),words].filter(Boolean).join(' ');
const TYPED={
 command:text=>command(inside(text,'command-name')||inside(text,'command-message'),inside(text,'command-args')),
 skill(text){
  const one='The user has provided the following instruction alongside the skill invocation: ',many='\nUser instruction: ';
  return command(/"([^"]*)"/.exec(text)?.[1]||'',between(text,text.lastIndexOf(one),one,'\n\n[Runtime note:')||between(text,text.indexOf(many),many,'\n\n[Loaded as part of the '));
 },
 answers(text){
  let given;try{given=JSON.parse(inside(text,'send_user_message_question_reply'));}catch{}
  return Array.isArray(given)?given.map(a=>[a?.answer].flat().filter(w=>typeof w==='string').join(', ')).join('\n'):text;
 },
};
// What the person wrote in a text that stands in their place.
export function personsWords(text){
 for(let rest=String(text||'');;){
  const start=rest.trimStart(),tag=PROGRAM_TAG.exec(start),close=tag?start.indexOf('</'+tag[1]+'>'):-1;
  if(close>=0){rest=start.slice(close+tag[1].length+3);continue;}
  const opener=PROGRAM_OPENERS.find(o=>start.startsWith(o.begins));
  if(!opener)return rest.replace(THEIR_TAGS,'');
  const {then_after_last:last,then_after:ends,until,typed}=opener;
  if(typed)return TYPED[typed](start);
  if(last){const at=start.lastIndexOf(last);rest=at<0?'':start.slice(at+last.length);continue;}
  if(!ends)return '';
  const [end,at]=ends.map(end=>[end,end===']'?closingBracket(start):start.indexOf(end)]).find(([,at])=>at>=0)||[];
  // An end that is missing: this is not the text the program writes, so all of it is read.
  if(!end)return rest;
  rest=start.slice(at+end.length);if(until)rest=rest.split(until)[0];
 }
}
