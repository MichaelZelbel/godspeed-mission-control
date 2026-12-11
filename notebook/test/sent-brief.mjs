// The morning brief as sent is a day file on this computer, not a note (core/brief-sent.mjs, 2.0.0-beta.44
// ticket 08). Tests that used to read it as store.get('notes', result.record_id) read it through this:
// the same shape ({id, content, created_at, fallback}), made from the day file the run named.
import {sentBrief,sentBriefs} from '../core/brief-sent.mjs';

export function sentNote(store,result){
 const day=result?.brief_day;
 const brief=day?sentBrief(store.root,day):null;
 return brief?{id:'brief-'+brief.day,title:'Your morning briefing',content:brief.text,created_at:brief.created_at,source_app:'morning-brief',brief_day:brief.day,evidence:brief.evidence,...(result.fallback?{fallback:true}:{})}:undefined;
}
// Every brief kept, oldest first, in the same shape.
export function sentNotes(store){
 return sentBriefs(store.root,{days:400}).reverse().map(b=>({id:'brief-'+b.day,title:'Your morning briefing',content:b.text,created_at:b.created_at,source_app:'morning-brief',brief_day:b.day}));
}
// The drafts, cut sentences and reasons the receipts do not keep.
export const sentDrafts=(store,result)=>sentBrief(store.root,result?.brief_day)?.drafts;
