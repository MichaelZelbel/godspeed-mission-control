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
// The card's id ("ship-list-2026-12-05"), which is for the programs: the record writes it on a line
// of its own or before a colon, and the person never needs to read it. A round can also name it
// ("Card: ship-list-2026-12-21"), which the brief gave out as "Next: Card: ship-list-2026-12-21 ..."
// (nightly of 21 December 2026).
const ID_LINE=/^\W*(?:(?:ship[- ]?list\s+)?(?:card|id)\s*:\W*)?([A-Za-z]\w*(?:-\w+){2,})\W*$/i,ID_HEAD=/^\(?([A-Za-z]\w*(?:-\w+){2,})\)?\s*:\s*/;
const ID_NAMED=/^\W*(?:ship[- ]?list\s+)?(?:card|id)\s*:\W*(?=[A-Za-z][\w-]*\d)([A-Za-z]\w*(?:-\w+){2,})(?=\W)[\s`'"*_)\].,:;]*/i;
// The card the recipe asks for has WHAT, IF IGNORED, NEXT and LINK on lines of their own. What
// happens if it is ignored is the card's, not the step's; the rest is read in the order written.
const IGNORED=/^\s*IF IGNORED\s*:/i,LABEL=/^\s*(?:WHAT|NEXT|LINK)\s*:\s*/i;
const LINKS=/https?:\/\/[^\s<>()"']+/g;

// Today's decision of the daily round, or null when it wrote none today or did not finish. Never an
// older day's: a decision is the choice of its own day. {id, day, source, file, card, for_you,
// nothing, line, links}: for_you is the section as written, line what it asks of the person in one
// line (without the card's id), card the id of the card it shows, or null.
export function roundDecision(root,day){
 if(!DECISION_DAY.test(String(day||'')))return null;
 let text;try{text=fs.readFileSync(decisionFile(root,day),'utf8');}catch{return null;}
 if(!text.trim()||text.includes(STAND_IN))return null;
 const forYou=sectionOf(text,'For you today');
 if(!forYou)return null;
 let card=null,lines=forYou.split('\n').filter(l=>l.trim()).filter(l=>{const id=ID_LINE.exec(l);if(id)card??=id[1];return !id;});
 // "nothing today, because ..." can be followed by the questions only the person can answer (the
 // recipe's weekly numbers): those still need them today.
 if(lines.length&&NOTHING.test(lines[0]))lines=lines.slice(1);
 let line=oneLine(lines.filter(l=>!IGNORED.test(l)).map(l=>l.replace(LABEL,'')).join(' '));
 const head=ID_NAMED.exec(line)||ID_HEAD.exec(line);if(head){card??=head[1];line=line.slice(head[0].length);}
 const links=[...new Set([...line.matchAll(LINKS)].map(m=>m[0].replace(/[.,;:!?]+$/,'')))];
 return {id:'next-action-'+day,day,source:'routines/next-action/'+day+'/decision.md',file:true,state:'selected',card,for_you:forYou,nothing:!line,line,links};
}

// A round that offers numbered choices ("1. Spend 15 minutes answering everyone waiting. 2. Go to
// the book evening. Reply with the numbers you want: <link>"): its first choice, which is its main
// one, as one action ("Spend 15 minutes answering everyone waiting."). null when the line is one
// action already. A brief that squeezed all three into one "Next:" line was refused as too long, or
// as "one move" when there were three (8 December 2026).
export function firstChoice(line){
 const m=/^\s*1[.)]\s+(.+?)\s+2[.)]\s+\S/.exec(String(line||''));
 if(!m)return null;
 const first=m[1].replace(LINKS,' ').replace(/\s+/g,' ').trim().replace(/[\s,;:]+$/,'');
 return first?(/[.!?]$/.test(first)?first:first+'.'):null;
}
