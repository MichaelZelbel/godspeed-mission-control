import fs from 'node:fs';
import path from 'node:path';

// THE DAILY ROUND'S DECISION OF A DAY. The daily round (mc-decide with the next-action recipe, 05:30
// by default) writes its decision to routines/next-action/<day>/decision.md, and its "For you today"
// section names the one thing that needs the person that day, often with a link, or says that
// nothing does. The goals page reads the newest one (goal-overview.mjs); the morning brief reads
// today's (briefing.mjs).
export const DECISION_DAY=/^\d{4}-\d{2}-\d{2}$/;
// What the daily round's runner writes in place of a decision when the round did not finish.
export const STAND_IN='did not finish and wrote no record of its own';
export const decisionFile=(root,day)=>path.join(root,'routines','next-action',day,'decision.md');

// The body of one "## <heading>" section of a decision record, '' when it has none.
export function sectionOf(markdown,heading){
 const text=String(markdown||'').replace(/\r/g,''),at=text.search(new RegExp('^## '+heading.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'[ \\t]*$','m'));
 if(at<0)return '';
 return text.slice(at).split('\n').slice(1).join('\n').split(/\n## /)[0].trim();
}

const oneLine=text=>String(text||'').split(/\s+/).filter(Boolean).join(' ');
// "nothing today, because ..." (the recipe's words for a day with nothing for the person).
const NOTHING=/^\W*(?:for you today\W*)?nothing\b/i;
// The card's id the record opens the section with ("ship-list-2026-12-05: ..."), which is for the programs.
const CARD_ID=/^\(?[A-Za-z]\w*(?:-\w+){2,}\)?\s*:\s*/;
const FIELD=/^\s*(WHAT|IF IGNORED|NEXT|LINK)\s*:\s*(.*)$/i;
const LINKS=/https?:\/\/[^\s<>()"']+/g;

// Today's decision of the daily round, or null when it wrote none today or did not finish. Never an
// older day's: a decision is the choice of its own day. {id, day, source, file, for_you, nothing,
// line, links}: for_you is the section as written, line what it asks of the person in one line.
export function roundDecision(root,day){
 if(!DECISION_DAY.test(String(day||'')))return null;
 let text;try{text=fs.readFileSync(decisionFile(root,day),'utf8');}catch{return null;}
 if(!text.trim()||text.includes(STAND_IN))return null;
 const forYou=sectionOf(text,'For you today');
 if(!forYou)return null;
 const first=forYou.split('\n').find(line=>line.trim())||'',nothing=NOTHING.test(first);
 // The card the recipe asks for: WHAT, IF IGNORED, NEXT and LINK on lines of their own. Its NEXT
 // opens the line, with what is ready and the link; what happens if ignored is the card's, not the step's.
 const fields=Object.fromEntries(forYou.split('\n').map(l=>FIELD.exec(l)).filter(Boolean).map(m=>[m[1].toUpperCase(),m[2].trim()]));
 const line=fields.NEXT?oneLine([fields.NEXT,fields.WHAT,fields.LINK].filter(Boolean).join(' ')):oneLine(forYou).replace(CARD_ID,'');
 const links=[...new Set([...line.matchAll(LINKS)].map(m=>m[0].replace(/[.,;:!?]+$/,'')))];
 return {id:'next-action-'+day,day,source:'routines/next-action/'+day+'/decision.md',file:true,state:'selected',for_you:forYou,nothing,line:nothing?'':line,links};
}
