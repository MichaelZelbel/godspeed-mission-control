import {briefJob,briefJobDay,briefNotice} from './brief-failure.mjs';
import {sentBrief} from './brief-sent.mjs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { slug, readableSlug, hash, identityIds, envelopeFields } from './records/store.mjs';
import {COPY_TYPES} from './copy-types.mjs';
import {nativeRows} from './native-personal.mjs';
import {dueRows} from './native-due.mjs';
import {assertAssistantRecord,assertAssistantLinks} from './assistant-mutations.mjs';
import {hermesJobs,nativeJobs,NativeScheduler} from './native-scheduler.mjs';
import {readMachineRecord,coachRoutineTimes} from './starting-routines.mjs';
import {readNotebookRoutines} from './notebook-routines.mjs';
import {isTalkGate,talkArea,talkCalendar} from './routine-times.mjs';
// The weekly check-in's own day and time, for Settings > Routine times (routine-times.mjs).
const talkRow=(job,root)=>{if(!isTalkGate(job))return {};const calendar=talkCalendar(talkArea(root));return calendar?{calendar,talk:true}:{};};
import {nativeCardRows} from './card-commands.mjs';
import {momentDates,endsBeforeStart,END_BEFORE_START} from './timestamps.mjs';
import {assertRealDate,assertRealClaimDates} from './real-dates.mjs';
import {fieldList} from './fields.mjs';
import {factRecordAnswerKey} from '../shared/fact-answers.mjs';
import {activityRows,tracked} from './activity.mjs';
// A record with no name and no nickname (only written before 2.0.0-beta.14, issue 266) is not listed
// among the people, though it stays on disk with whatever links to it.
import {personNames} from './person-names.mjs';

// A moment as read: the stored original with every correction laid over it by sequence, then id.
// A correction's patch replaces the one before it key by key; the write check judges the same merge.
const applyCorrections=(original,corrections)=>corrections.slice().sort((a,b)=>a.sequence-b.sequence||String(a.id).localeCompare(String(b.id))).reduce((r,c)=>({...r,...c.patch,_hash:c._hash}),original);
const inventory = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../docs/full-version/source-inventory.json', import.meta.url)), 'utf8'));
// The columns each kind has in the app's schema (the screens were written
// against notebook/ui/src/integrations/supabase/types.ts), parsed rather than
// kept as a second list that would drift, for the write-filter check below
// (issue 950). Kinds the schema does not know are judged by their rows instead.
const schemaColumns = new Map();
{
  const text = fs.readFileSync(fileURLToPath(new URL('../ui/src/integrations/supabase/types.ts', import.meta.url)), 'utf8');
  for (const kind of text.slice(0, text.indexOf('\n    Functions: {')).matchAll(/\n      ([a-z_0-9]+): \{\n        Row: \{\n([\s\S]*?)\n        \}/g))
    schemaColumns.set(kind[1], new Set([...kind[2].matchAll(/^          ([a-z_0-9]+)\??:/gm)].map(column => column[1])));
}
// Tables of the unreachable pages Menerio shipped, whose files are gone from the tree but whose records stay.
const deleted = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../data/deleted-source-inventory.json', import.meta.url)), 'utf8'));
export const tables = new Set([...inventory.dependencies.flatMap(d => d.tables), ...deleted.tables].filter(t => t !== 'note-attachments'));
for (const table of ['goals', 'jobs', 'job_receipts', 'settings', 'permissions', 'decisions', 'habits', 'journal', 'deadlines', 'comments', 'notifications', 'note_conversations', 'import_mappings','record_history','event_corrections','embeddings']) tables.add(table);
for(const table of ['health_episodes','medications','health_observations','watch_topics','watch_observations','domain_watches','domain_watch_observations','outside_numbers','subscriptions','forecasts','work_items','coach_talks','connector_status','work_tool_receipts','approvals','command_receipts'])tables.add(table);
// The Lexicon's records (Menerio's wiki pages, their sources and revisions)
// are no part of the notebook since 8 October 2026, so that every kind of
// record is one the notebook shows and lets its owner edit.
// An import from Menerio leaves them in its source archive.
export const retiredTables = new Set(['wiki_pages', 'wiki_page_sources', 'wiki_revisions']);
for (const table of retiredTables) tables.delete(table);
const views = new Set(['world_entities', 'world_events', 'world_claims', 'profile_facts', 'v_ai_allowance_current','coach_talks','habits','journal']);
for(const table of ['watch_candidates','watch_runs','watch_findings'])tables.add(table);
for(const table of ['lead_entries','lead_runs','lead_examples','lead_positions','lead_contacts','lead_market','radar_decisions','radar_trials','radar_trial_results'])tables.add(table);
tables.add('lead_measurements');
tables.add('lead_comparisons');
// A "track" for a tracker that does not exist yet, held for its one yes (D-321).
tables.add('tracker_proposals');tables.add('tracker_deletions');
// A meal held for its one question about an amount, and her answer (D-321 step 5).
tables.add('food_questions');
// The option the owner chose in a morning brief, one record per main item and day (brief-options.mjs).
tables.add('brief_answers');
// What the notebook has already copied out of due/ and world/events/, per old file (due-copy.mjs).
for(const type of COPY_TYPES)tables.add(type);
const defaults = {
  // Postgres filled in status; an item saved without one would now be left
  // out by Actions' .neq("status", "dismissed"), since NULL <> x is not true.
  action_items: { status: 'open' },
  contacts: { notes: null, app_mappings: {}, merged_into: null, is_favorite: false, is_sensitive: false, last_viewed_at: null },
  contact_groups:{is_archived:false,is_trashed:false,parent_group_id:null,sensitivity:'normal',group_type:'custom',stages:[],success_criteria:[],attributes_schema:{},status:'active'},
  contact_group_memberships:{status:'new',position:0,attributes:{},notes:null},
  entities: { description: null, entity_type: 'other', ai_visibility: 'visible', is_sensitive: false },
  collections: { field_schema: [], visibility: 'personal', icon: null, description: null, agent_instructions: null, settings: {} },
  collection_items: { data: {}, is_favorite: false, folder_id: null, last_viewed_at: null },
  profile_categories: { contact_id: null, sort_order: 0, visibility_scope: 'personal', icon: 'User' },
  claims: { subject_type: 'self', subject_id: null, valid_to: null, valid_from: null, confidence: 'confirmed', cardinality: 'one', source_type: 'manual', origin: 'manual' },
  fact_slots: { subject_type: 'self', subject_id: null, contact_id: null, category_slug: null, show_to_agent: true, is_pinned: false, cardinality: 'one' },
  review_queue: { status: 'pending_review', payload: {}, is_sensitive: false, applied_at: null, blocked_at: null, snoozed_until: null, reviewed_at: null, source_note_id: null },
  moments: { description: null, happened_end: null, person_id: null, category: null, status: 'confirmed', ai_visibility: 'visible', participants: [], metadata: {} },
  contact_relationships: { status: 'confirmed', confidence: 'confirmed', valid_to: null, metadata: {} },
  profiles: { display_name: 'Owner', timezone: 'UTC', preferences: {} },
};
const links = { contact_id: 'contacts', person_id: 'contacts', note_id: 'notes', source_note_id: 'notes', linked_note_id: 'notes',
  collection_id: 'collections', folder_id: 'collection_item_folders', moment_id: 'moments', entity_id: 'entities',
  from_contact_id: 'contacts', to_contact_id: 'contacts', parent_folder_id: 'collection_item_folders', claim_id: 'claims', slot_id: 'fact_slots', category_id: 'profile_categories', group_id: 'contact_groups',parent_group_id:'contact_groups',target_note_id:'notes',evidence_note_id:'notes',document_id:'notes',topic_id:'contact_topics' };
// PostgREST's grammar for or(), and() and in-lists: a double-quoted value
// keeps its commas, dots and parentheses, and inside the quotes a backslash
// takes the next character as it is. Until 6 October 2026 a \" ended the
// quotes here and a \\ stayed doubled, so pgOrValue's output never matched.
function splitFilters(text){let depth=0,quoted=false,part='',items=[];for(let i=0;i<text.length;i++){const c=text[i];if(quoted&&c==='\\'){part+=c+(text[++i]??'');continue;}if(c==='"')quoted=!quoted;else if(!quoted&&c==='(')depth++;else if(!quoted&&c===')')depth--;if(c===','&&!depth&&!quoted){items.push(part);part='';}else part+=c;}if(part)items.push(part);return items;}
const unquote=value=>value.length>1&&value.startsWith('"')&&value.endsWith('"')?value.slice(1,-1).replace(/\\([\s\S])/g,'$1'):value;
const list=value=>Array.isArray(value)?value:splitFilters(String(value).replace(/^\(([\s\S]*)\)$/,'$1')).map(unquote);
const negate=result=>result===null?null:!result;
const partPattern=/^(.+?)\.(not\.)?(eq|neq|is|in|like|ilike|gt|gte|lt|lte)\.([\s\S]*)$/;
const nestedOps=['and','or','not.and','not.or'];
function filterExpression(row,text){
  for(const op of nestedOps)if(text.startsWith(op+'(')&&text.endsWith(')')){const result=condition(row,[op.replace('not.',''),'',text.slice(op.length+1,-1)]);return op.startsWith('not.')?negate(result):result;}
  const match=text.match(partPattern);if(!match)throw new Error('Invalid filter expression');
  const [,key,not,op,raw]=match,value=op==='in'?list(raw):/^(null|true|false)$/.test(raw)?JSON.parse(raw):unquote(raw);
  const result=condition(row,[op,key,value]);return not?negate(result):result;
}
// Postgres LIKE: % is any run of characters, line breaks included, _ exactly
// one, a backslash takes the next character literally, and the pattern covers
// the whole text; ILIKE folds case. Until 6 October 2026 % stopped at a line
// break, so the notes search missed every note of more than one line, and the
// backslash the screens put before _ and % was a character to find: "cool_cat"
// was not found in People and was added a second time.
const likes=new Map();
function likePattern(op,pattern){
  const known=likes.get(op+'\0'+pattern);if(known)return known;
  const runs=[''],chars=[...pattern];
  for(let i=0;i<chars.length;i++){
    let c=chars[i];if(c==='%'){runs.push('');continue;}if(c==='_'){runs[runs.length-1]+='.';continue;}
    if(c==='\\'){if(++i===chars.length)throw new Error('LIKE pattern must not end with escape character');c=chars[i];}
    runs[runs.length-1]+=c.replace(/[.*+?^${}()|[\]\\/]/g,'\\$&');
  }
  // Each run between two % is taken at its first place and never tried again
  // (a lookahead does not backtrack), so several % in one pattern cannot turn
  // a long note into minutes of backtracking.
  const source=runs.length===1?runs[0]:runs[0]+runs.slice(1,-1).map((run,i)=>'(?=(.*?'+run+'))\\'+(i+1)).join('')+'.*'+runs.at(-1);
  const expression=new RegExp('^(?:'+source+')$',op==='ilike'?'isu':'su');
  if(likes.size>500)likes.clear();likes.set(op+'\0'+pattern,expression);return expression;
}
// One order for everything that sorts or pages, as the app's Postgres had it:
// text by its collation (apple before Zebra, Ömer beside Otto), with ties
// between different texts broken by their characters so the order is total.
const collation=new Intl.Collator('en');
export function compareValues(a,b){if(typeof a==='string'&&typeof b==='string')return collation.compare(a,b)||(a<b?-1:a>b?1:0);return a<b?-1:a>b?1:0;}
function getValue(row, key) { return key.replaceAll('->>', '.').replaceAll('->', '.').split('.').reduce((v, k) => v?.[k], row); }
function contains(a, b) { return Array.isArray(b) ? b.every(v => (a || []).includes(v)) : b && typeof b === 'object' ? Object.entries(b).every(([k, v]) => contains(a?.[k], v)) : a === b; }
// The or() grammar is text, and Postgres reads a value as its column's type:
// position.eq.1 is the number 1, is_trashed.eq.false the boolean.
const cast=(a,v)=>typeof v!=='string'?v:typeof a==='number'&&v.trim()!==''&&Number.isFinite(Number(v))?Number(v):typeof a==='boolean'&&(v==='true'||v==='false')?v==='true':v;
// Postgres answers a comparison with an empty (NULL) value as unknown, and a
// row is kept only for true: NULL <> 'done' is not true, nor is NOT (NULL =
// 'done'), nor NULL < 5. Until 6 October 2026 neq, not and lt kept such rows.
// condition() answers true, false or null for unknown; callers keep === true.
const comparisons=new Set(['eq','neq','in','contains','overlaps','gt','gte','lt','lte','like','ilike']);
// Each filter is a list of three: an operator, a column and a value. One of another shape, such as
// {"field":"id","operator":"eq","value":...}, is refused in words; until 12 October 2026 it
// reached condition() and failed as "object is not iterable", which an assistant is shown only as
// "Something went wrong on the server" (the book's capture run, Finding 5).
const filterExample='["eq","id","<id>"]';
const operations=['select','insert','upsert','update','delete'];
const filterHelp='Each filter is a list of three: an operator, a column and a value, for example '+filterExample;
export function checkFilters(filters){
  if(!Array.isArray(filters))throw new Error('filters is a list. '+filterHelp+'.');
  for(const f of filters){
    if(!Array.isArray(f)||f.length<2||typeof f[0]!=='string'||typeof f[1]!=='string')throw new Error(filterHelp+'; got '+String(JSON.stringify(f)).slice(0,120)+'.');
    if(!['or','and','not','is'].includes(f[0])&&!comparisons.has(f[0]))throw new Error('Unsupported filter '+f[0]+'. '+filterHelp+'.');
    if(f[0]==='not'&&(!Array.isArray(f[2])||typeof f[2][0]!=='string'))throw new Error('A "not" filter is ["not","<column>",["<operator>",<value>]].');
  }
}
// Issue 950: an update or delete whose filter could never pick a record used to
// answer 200 with nothing changed, so a typo in a field name looked the same as
// "no record matched". Refused here, before anything is read or written, the
// way the no-filter refusal in execute() is: a clause with no value or an empty
// or null one (null is the value "is" is for), or a field the kind does not
// have. A field every stored record carries (records/store.mjs, envelopeFields)
// needs no kind judgment, and a well-formed filter that simply matches nothing
// still answers 200, and reads keep every filter they accept.
const head=key=>key.replaceAll('->>','.').replaceAll('->','.').split('.')[0];
const short=f=>String(JSON.stringify(f)).slice(0,120);
// Kinds outside the old UI schema still have fields of their own. Keep these
// beside the write check and derive them from the code that creates each kind,
// so an empty kind is judged the same way as one that already has records.
// Notes also expose two computed list fields and document skip_processing for
// add-ons, although none of the three has to be stored on a fresh notebook.
const declaredFields=new Map(Object.entries({
  comments:['note_id','content','author'],
  goals:['title','own_words','status','areas','progress','measure','lead','changes','kind','area','deadline','serves','depends_on','protected','importance','legacy_fields','legacy_log','legacy_source','legacy_content'],
  note_conversations:['context_key','state','completed_request_ids'],
  notes:['skip_processing','content_preview','content_length'],
}).map(([kind,fields])=>[kind,new Set(fields)]));
export function checkWriteFilters(table,filters,rows){
  const columns=schemaColumns.get(table),declared=declaredFields.get(table),judged=!!columns||!!declared||rows.length>0;
  // hasOwn, not `in`: the fallback would make every Object.prototype name
  // (toString, constructor, ...) a "known" field on every kind.
  const known=field=>envelopeFields.has(field)||Object.hasOwn(defaults[table]||{},field)||columns?.has(field)||declared?.has(field)||rows.some(r=>r&&Object.hasOwn(r,field));
  // The fields an or() or and() text names, nested parts included. A part the
  // PostgREST grammar does not read is refused here, and so is an empty and()
  // or not.or(), which is true for every row: both are otherwise left to
  // filterExpression and condition, which run per row, so on a kind with no
  // records nothing would refuse them (issue 950).
  const empty=f=>new Error('The filter '+short(f)+' has an empty value, so it cannot pick any record. '+filterHelp+'.');
  // negated: inside a not, every empty nested part is refused, since the not
  // turns the ones that match nothing into ones true for every row.
  const walk=(f,text,negated,keys)=>{for(const part of splitFilters(String(text))){
    const nested=nestedOps.find(op=>part.startsWith(op+'(')&&part.endsWith(')'));
    if(nested){
      const inner=part.slice(nested.length+1,-1);
      if(!inner.trim()&&(negated||nested==='and'||nested==='not.or'))throw empty(f);
      walk(f,inner,negated,keys);
    }
    else{const match=part.match(partPattern);if(!match)throw new Error('Invalid filter expression');
      // An empty in-list matches nothing; negated, by not. or inside a not, it is true for every row.
      if(match[3]==='in'&&(match[2]||negated)&&!list(match[4]).length)throw empty(f);
      keys.add(match[1]);}}};
  const keysOf=f=>{
    if(f[0]!=='or'&&f[0]!=='and')return [f[1]];
    const keys=new Set();walk(f,f[2],false,keys);return [...keys];
  };
  for(const f of filters){
    if(f.length<3)throw new Error('The filter '+short(f)+' is missing its value. '+filterHelp+'.');
    let keys;
    if(f[0]==='not'){
      keys=[f[1]];
      // The clause is read per row by condition(); on a kind with no records
      // nothing would read it, so it is judged here like condition judges it.
      // A not inside the not is followed down: ["not",["eq","Ana"]].
      let inner=f[2];
      for(;;){
        if(inner.length<2)throw new Error('The filter '+short(f)+' is missing its value. '+filterHelp+'.');
        if(!['is','or','and','not'].includes(inner[0])&&!comparisons.has(inner[0]))throw new Error('Unsupported filter '+inner[0]+'. '+filterHelp+'.');
        if(inner[0]!=='not')break;
        if(!Array.isArray(inner[1])||typeof inner[1][0]!=='string')throw new Error('A "not" filter is ["not","<column>",["<operator>",<value>]].');
        inner=inner[1];
      }
      if(inner[0]!=='is'&&(inner[1]===''||inner[1]===null))throw empty(f);
      // A not over an empty in-list is true for every row.
      if(inner[0]==='in'&&!list(inner[1]).length)throw empty(f);
      // The text of an or/and inside a not gets the walk top-level text gets.
      if(inner[0]==='or'||inner[0]==='and'){const set=new Set();walk(f,inner[1],true,set);keys.push(...set);}
    }
    else if(f[0]!=='is'&&(f[2]===''||f[2]===null))throw new Error('The filter '+short(f)+' has an empty value, so it cannot pick any record. '+filterHelp+'.');
    if(!keys)keys=keysOf(f);
    if(judged)for(const key of keys)if(!known(head(key)))throw new Error(table+' has no field "'+head(key)+'", so this filter cannot pick any record. '+filterHelp+'.');
  }
}
function condition(row, [op, key, value]) {
  if (op === 'or' || op === 'and') { const results = splitFilters(String(value)).map(part => filterExpression(row, part)), decisive = op === 'or'; return results.includes(decisive) ? decisive : results.includes(null) ? null : !decisive; }
  if (op === 'not') return negate(condition(row, [value[0], key, value[1]]));
  const a = getValue(row, key);
  if (op === 'is') return value === null ? a == null : a === value;
  if (!comparisons.has(op)) throw new Error('Unsupported filter ' + op);
  if (a == null) return null;
  const v = cast(a, value);
  switch (op) {
    case 'eq': return a === v; case 'neq': return a !== v;
    // .not('id','in','(a,b)') sends the list as text; it was searched as text.
    case 'in': return list(value).some(item => a === cast(a, item)); case 'contains': return contains(a, value);
    case 'overlaps': return (a || []).some(x => value.includes(x));
    case 'gt': return compareValues(a, v) > 0; case 'gte': return compareValues(a, v) >= 0; case 'lt': return compareValues(a, v) < 0; case 'lte': return compareValues(a, v) <= 0;
    case 'like': case 'ilike': return likePattern(op, String(value)).test(String(a));
  }
}
// The columns a selection names, as a database would return them; null for
// "everything" or for anything this does not understand. The id and the
// version hash always come along: the dashboard needs both to save safely.
// Sending every column regardless sent the notes list as 63 MB of full text.
const topLevel=text=>{const items=[];let depth=0,part='';for(const c of text){if(c==='(')depth++;if(c===')')depth--;if(c===','&&!depth){items.push(part.trim());part='';}else part+=c;}if(part.trim())items.push(part.trim());return items;};
const EMBED=/^(?:(\w+):)?(\w+)((?:!\w+)*)\s*\(/;
export function projection(selection){
  const text=String(selection??'*').trim();if(!text||text==='*')return null;
  const keys=new Set(['id','_hash']);
  for(const item of topLevel(text)){
    if(item==='*')return null;
    const join=item.match(EMBED);if(join){keys.add(join[1]||join[2]);continue;}
    const plain=item.match(/^\w+$/);if(plain){keys.add(item);continue;}
    return null;
  }
  return keys;
}
// The records a selection embeds, as PostgREST reads them: the name they
// arrive under, the table or the foreign key column, !inner, and a
// constraint named as a hint (notes!review_queue_source_note_id_fkey).
function embedsOf(selection){return topLevel(String(selection??'')).flatMap(item=>{const m=item.match(EMBED);if(!m)return [];const hints=m[3].split('!').filter(Boolean);return [{alias:m[1]||m[2],name:m[2],inner:hints.includes('inner'),hint:hints.find(h=>h!=='inner'&&h!=='left')||null}];});}
// A row as the table shows it: its defaults filled in, and a group's own
// type rather than the kind of record it is stored as.
const shaped=(table,r)=>({...(defaults[table]||{}),...r,...table==='contact_groups'?{type:r.group_type||'custom'}:table==='contact_group_memberships'?{last_movement_at:r.last_movement_at||r.created_at}:{}});
// Whether a claim holds on a day (YYYY-MM-DD): the one definition of a current
// value, for the profile views and for writing a fact. A claim without a start
// (Menerio's undated imports) holds from always. Until 6 October 2026 writing a
// fact read such a claim as never current, so a new value left two current ones.
// The person a group member is: someone Menerio merged into another is the
// one they went into.
function memberOf(people){
  const byId=new Map(people.map(c=>[c.id,c])),byUid=new Map(people.map(c=>[c.uid,c]));
  return id=>{let person=byId.get(id);for(let hops=0;person?.merged_into&&hops<5;hops++)person=byId.get(person.merged_into)||byUid.get(person.merged_into);return person?.id||id;};
}
export const claimHolds=(claim,day)=>(!claim.valid_from||claim.valid_from<=day)&&(!claim.valid_to||claim.valid_to>day);
// A note folder's path as the Notes page writes it: no leading, trailing or doubled slash. The page
// strips, collapses and then trims (Notes.tsx), which can leave a slash the trim uncovered
// ("/Travel//Japan/ "), so the ends are stripped once more and the shape always holds.
const folderPath=raw=>String(raw??'').replace(/^\/+|\/+$/g,'').replace(/\/+/g,'/').trim().replace(/^\/+|\/+$/g,'');
const namedFolder=(raw,missing)=>{const path=folderPath(raw);if(!path)throw new Error(missing);return path;};
// "A/B/C" sits in "A/B", which sits in "A": every one of them is a folder of its own.
const folderLine=path=>path?path.split('/').map((part,i,parts)=>parts.slice(0,i+1).join('/')):[];
// Is this path the folder itself, or something under it?
const underFolder=(path,folder)=>path===folder||path.startsWith(folder+'/');
export class QueryService {
  constructor(store) { this.store = store; }
  // ONE READ OF THE VAULT SERVES EVERY STEP INSIDE, the store's own reads as well as this
  // service's (records/store.mjs, snapshot). A reminder is a record now (#90), and dueRows
  // reaches the store for its pages, its moments and the installation's clock, so a read that
  // held only this service's snapshot read the whole vault six times for one Settings poll
  // (/api/personal, every five seconds) and nine times for one chat context
  // (notebook/test/chat-context-snapshot.test.mjs, 30 October 2026). A write inside still
  // refreshes the view it wrote, through scan(true).
  withSnapshot(read){return this.store.snapshot(()=>{this.snapshotDepth=(this.snapshotDepth||0)+1;try{return read();}finally{this.snapshotDepth--;}});}
  rows(table) {
    // With the original assistant the routines are Hermes' jobs, plus the notebook's own record
    // routines that run beside them (NativeScheduler.recordKinds). Until 6 October 2026 only
    // Hermes' were listed, so a watch or radar routine could be neither seen nor paused.
    // The routines a first goal started say in a sentence what they do (starting-routines.mjs).
    if(table==='jobs'&&this.nativeHermesHome){
      if(!this.snapshotDepth)this.store.scan();
      const routines=readNotebookRoutines(this.store),jobs=hermesJobs(this.nativeHermesHome);
      const what=new Map([...(readMachineRecord(this.store)?.jobs||[]),...routines.jobs].filter(j=>j.what).map(j=>[j.id,j.what]));
      const brief=briefJob(jobs,this.store.root,routines),day=briefJobDay(this.store,brief);
      const saved=day?sentBrief(this.store.root,day):null;
      const notice=saved&&!saved.failed?briefNotice(saved):null;
      return [...nativeJobs(this.nativeHermesHome,this.store.device,jobs).map(j=>({
        ...j,...(what.has(j.id)?{what:what.get(j.id)}:{}),...coachRoutineTimes(j,this.store.root),
        ...talkRow(j,this.store.root),...(notice&&j.id===brief.id?{delivery_notice:notice}:{}),
      })),...this.store.list('jobs').filter(j=>NativeScheduler.recordKinds.includes(j.kind))];
    }
    if(this.nativeHermesHome&&['goals','forecasts','work_items'].includes(table)){
     const cards=nativeCardRows(this.store,table);
     if(table!=='work_items')return cards;
     // THE NOTEBOOK'S OWN REPAIR ITEMS (#163). With the original assistant the work list is the
     // assistant's work cards, and until 3 November 2026 that was all it held: a repair item the
     // notebook files itself (a morning brief that left out a line breaking the person's writing
     // rules, a routine that missed its run) is a record with no card, so it was saved and never
     // listed, and the person was never told. They are listed beside the cards; a card's own record
     // (legacy_source) and an id a card already has are the card's, not a second item.
     if(!this.snapshotDepth)this.store.scan();
     const ids=new Set(cards.map(card=>card.id));
     const own=(typeof this.store.ofType==='function'?this.store.ofType('work_items'):[...this.store.records.values()].filter(r=>r.type==='work_items'))
      .filter(r=>r.kind==='repair'&&!r.removed_at&&!r.legacy_source&&!ids.has(r.id));
     return [...cards,...own];
    }
    if(!this.snapshotDepth)this.store.scan();
    // Records of one type come from the store's per-type lists: filtering all
    // sixteen thousand records once per table and query added up.
    let everything=null;const all=()=>everything||=[...this.store.records.values()];
    const ofType=type=>typeof this.store.ofType==='function'?this.store.ofType(type):all().filter(r=>r.type===type);
    const memo=new Map(),list = type => {
      if(memo.has(type))return memo.get(type);
      // A reminder with a day attached is listed once, through dueRows: the page itself is left out
      // above and dueRows puts it back with what only the program that owns it can work out - which
      // window is open, how loud it is today, the one sentence it says - from the records
      // (tools/due.js on the notebook's store, #90). Listing the page as well would stand it in
      // this list twice, in the brief, in Settings and in the chat's context.
      const values=ofType(type).filter(r=>!r.removed_at&&!(type==='deadlines'&&r.native_slug));if(type==='deadlines')values.push(...this.store.snapshot(()=>dueRows(this.store)));
      if(type!=='moments'){memo.set(type,values);return values;}
      const byMoment=new Map();for(const c of ofType('event_corrections')){let l=byMoment.get(c.moment_id);if(!l)byMoment.set(c.moment_id,l=[]);l.push(c);}
      // Dates as ISO 8601, the shape the Menerio screens read (timestamps.mjs).
      const corrected=values.map(original=>momentDates(applyCorrections(original,byMoment.get(original.id)||[]))).filter(r=>!r.removed_at);
      memo.set(type,corrected);return corrected;
    };
    const get=(type,id)=>this.store.records.get(type+'/'+id)||ofType(type).find(r=>(r.former_ids||[]).includes(id))||ofType(type).find(r=>(r.aliases||[]).includes(id));
    // A person merged into another is not a second entity (19 of them on the
    // real notebook showed in World until 6 October 2026).
    if (table === 'world_entities') return [...list('contacts').filter(r => !r.merged_into).map(r => ({ ...r, source_table: 'contact', kind: 'person', description: r.notes || null, ai_visibility: r.ai_visibility || 'visible' })), ...list('entities').map(r => ({ ...r, source_table: 'entity', kind: r.entity_type }))];
    if (table === 'world_events') return list('moments').map(r => ({ ...r, source_table: 'moment' }));
    if (table === 'world_claims') return [...this.rows('profile_facts').filter(r=>r.visibility_scope!=='private').map(r=>({...r,id:r.claim_id,source_table:'claim',subject_kind:r.subject_type,category:r.category_slug||'other',object_id:null,source_kind:r.source_type,source_ref:r.source_id})),...list('contact_relationships').map(r=>({...r,source_table:'contact_relationship',subject_kind:r.source_type,subject_id:r.source_id,category:'relationship',attribute:'relationship',value:r.custom_label||r.label,object_id:r.target_id,cardinality:'many',confidence:r.confidence||'likely'}))];
    if (table === 'profile_facts') {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: list('profiles')[0]?.timezone || 'UTC' }).format(new Date());
      const claims = list('claims');
      const fieldKey = r => JSON.stringify([r.subject_type, r.subject_id ?? null, r.attribute]);
      const slots = new Map();
      for (const slot of list('fact_slots')) {
        const key = fieldKey(slot);
        if (!slots.has(key)) slots.set(key, slot);
      }
      const currentAnswers = new Map();
      for (const claim of claims) {
        if (!claimHolds(claim, today)) continue;
        const key = fieldKey(claim);
        if (!currentAnswers.has(key)) currentAnswers.set(key, new Set());
        currentAnswers.get(key).add(factRecordAnswerKey(claim));
      }
      return claims.map(r => {
      const key = fieldKey(r), slot = slots.get(key);
      const category = list('profile_categories').find(s => s.slug === slot?.category_slug && (s.contact_id || null) === (r.subject_type === 'contact' ? r.subject_id : null));
      return { ...r, claim_id: r.id, contact_id: r.subject_type === 'contact' ? r.subject_id : null, is_current: claimHolds(r, today),
        slot_id: slot?.id || null, label: slot?.label || r.attribute, category_slug: slot?.category_slug || null, category_name: category?.name || null,
        cardinality:slot?.cardinality||r.cardinality,visibility_scope: category?.visibility_scope || 'all', show_to_agent: slot?.show_to_agent ?? false, is_pinned: slot?.is_pinned ?? false, has_conflict: (slot?.cardinality||r.cardinality)!=='many'&&(currentAnswers.get(key)?.size ?? 0)>1 };
      });
    }
    if (table === 'v_ai_allowance_current') return [];
    if(table==='notifications')return list(table).map(r=>{
      const note=r.record_id?get('notes',r.record_id):null;
      const brief=r.brief_day&&!r.record_id;return {...r,title:r.title||note?.title||(brief?'Your morning briefing':'Godspeed needs your attention'),body:r.body||r.message||r.reason||note?.content||null,link:r.link||(note&&!note.is_trashed?'/dashboard/notes/'+note.id:brief?'/dashboard':'/dashboard/settings'),is_read:r.is_read??r.status==='resolved'};
    });
    if(table==='conversation_messages')return list(table).map(r=>({...r,person_id:r.person_id||r.contact_id||null}));
    if(table==='activity_events'){
      const derived=activityRows({records:all().filter(r=>tracked.has(r.type)),history:list('record_history'),corrections:list('event_corrections'),find:(type,id)=>this.store.records.get(type+'/'+id)});
      return [...new Map([...list(table),...derived].map(r=>[r.id,r])).values()];
    }
    if(table==='weekly_reviews')return list(table).map(r=>({...r,review_data:{...r.review_data,gaps:typeof r.review_data?.gaps==='string'?[r.review_data.gaps]:r.review_data?.gaps||[]}}));
    // A membership of a person merged into another belongs to the person they
    // went into: shown as theirs, or not at all when they are a member already.
    // The real "Dream 100" group showed 100 members, one of them twice.
    // Two merged duplicates in one group show as that person once.
    if(table==='contact_group_memberships'){
      const people=new Map(list('contacts').map(c=>[c.id,c])),target=memberOf(list('contacts')),rows=list(table);
      const members=new Set(rows.filter(m=>!people.get(m.contact_id)?.merged_into).map(m=>m.group_id+'/'+m.contact_id)),shown=new Set();
      return rows.flatMap(r=>{const base={...defaults.contact_group_memberships,...r,last_movement_at:r.last_movement_at||r.created_at};if(!people.get(r.contact_id)?.merged_into)return [base];const to=target(r.contact_id),key=r.group_id+'/'+to;if(members.has(key)||shown.has(key))return [];shown.add(key);return [{...base,contact_id:to}];});
    }
    if(table==='collection_items')return list(table).map(r=>{const collection=get('collections',r.collection_id),primary=collection?.field_schema?.find(f=>f.primary),title=primary?r.data?.[primary.key]:r.title;return {...defaults.collection_items,...r,title:title==null?'Untitled':String(title)};});
    return [...list(table),...(['coach_talks','habits','journal','health_episodes','medications'].includes(table)?nativeRows(this.store,table):[])].map(r => shaped(table, r));
  }
  // rows() already read a consistent snapshot; joins resolve from that same
  // snapshot through one map of identities per view of the store, rather than
  // rescanning the vault once per joined item. A removed record is gone, as a
  // deleted row is: a membership of a deleted group embeds no group.
  identity(type,id){
    if(this.identityFor!==this.store.records){this.identityCache=new Map();for(const record of this.store.records.values())if(!record.removed_at)for(const id of [...identityIds(record),...record.aliases||[]])if(!this.identityCache.has(record.type+'/'+id)||id===record.id)this.identityCache.set(record.type+'/'+id,record);this.identityFor=this.store.records;}
    return this.identityCache.get(type+'/'+id)||null;
  }
  inSnapshot(read){this.snapshotDepth=(this.snapshotDepth||0)+1;try{return read();}finally{this.snapshotDepth--;}}
  // Which records an embed brings, read from the links between tables the way
  // PostgREST reads foreign keys: a column of this row naming one record
  // (contacts:contact_id, notes!..._source_note_id_fkey, notes(*) by note_id),
  // or else the embedded table's records whose column names this row, as a
  // list (a group's contact_group_memberships).
  relation(table,embed,rows){
    if(links[embed.name])return {target:links[embed.name],column:embed.name};
    if(/_id$/.test(embed.name)&&tables.has(embed.alias))return {target:embed.alias,column:embed.name};
    if(!tables.has(embed.name))return null;
    const usual=embed.name.replace(/ies$/,'y').replace(/s$/,'')+'_id',toward=Object.keys(links).filter(k=>links[k]===embed.name).sort((a,b)=>(b===usual)-(a===usual));
    const column=(embed.hint&&toward.filter(k=>embed.hint.includes(k)).sort((a,b)=>b.length-a.length)[0])||toward.find(k=>rows.some(r=>r[k]!==undefined));
    if(column)return {target:embed.name,column};
    const back=Object.keys(links).filter(k=>links[k]===table&&(!embed.hint||embed.hint.includes(k)));
    if(!back.length)return toward.length?{target:embed.name,column:toward[0]}:null;
    const children=this.inSnapshot(()=>this.rows(embed.name)),by=back.find(k=>children.some(c=>c[k]!==undefined))||back[0],of=new Map();
    for(const child of children){let list=of.get(child[by]);if(!list)of.set(child[by],list=[]);list.push(child);}
    return {target:embed.name,column:by,children:of};
  }
  // Embedded records come after a row's own filters and before counting and
  // paging, as in PostgREST: a filter on an embedded column narrows what is
  // embedded, and with !inner a row left with nothing embedded is left out.
  embed(table,rows,embeds,filters){
    if(!rows.length)return rows;
    const plans=embeds.flatMap(e=>{const relation=this.relation(table,e,rows);return relation?[{...e,...relation,filters:filters.filter(f=>f[1].startsWith(e.alias+'.')).map(([op,key,value])=>[op,key.slice(e.alias.length+1),value])}]:[];});
    return rows.flatMap(r=>{
      const extra={};
      for(const e of plans){
        let value;
        if(e.children)value=[r.id,...r.former_ids||[]].flatMap(id=>e.children.get(id)||[]).filter(child=>e.filters.every(f=>condition(child,f)===true));
        else{const found=r[e.column]?this.identity(e.target,r[e.column]):null,record=found&&shaped(e.target,found);value=record&&e.filters.every(f=>condition(record,f)===true)?record:null;}
        if(e.inner&&(e.children?!value.length:!value))return [];
        extra[e.alias]=value;
      }
      return [{...r,...extra}];
    });
  }
  references(type, value) {
    const refs = [...(value.references || [])].filter(r => !r.field);
    for (const [key, target] of Object.entries(links)) if (value[key]) {
      const record = this.store.get(target, value[key]); refs.push({ type: target, id: value[key], ...(record ? { uid: record.uid } : {}), field: key });
    }
    if (value.subject_id && ['contact', 'entity'].includes(value.subject_type)) {
      const target = value.subject_type === 'contact' ? 'contacts' : 'entities', record = this.store.get(target, value.subject_id);
      refs.push({ type: target, id: value.subject_id, ...(record ? { uid: record.uid } : {}), field: 'subject_id' });
    }
    if(type==='claims'&&value.source_id&&['note','moment'].includes(value.source_type)){const target=value.source_type==='note'?'notes':'moments',record=this.store.get(target,value.source_id);refs.push({type:target,id:value.source_id,...record?{uid:record.uid}:{},field:'source_id'});}
    if(type==='contact_relationships')for(const end of ['source','target'])if(value[end+'_id']&&['contact','entity'].includes(value[end+'_type'])){
      const target=value[end+'_type']==='contact'?'contacts':'entities',id=value[end+'_id'],record=this.store.get(target,id);
      refs.push({type:target,id,...record?{uid:record.uid}:{},field:end+'_id'});
    }
    if(type==='collection_items'&&value.collection_id){
      const collection=this.store.get('collections',value.collection_id);
      for(const field of collection?.field_schema||[]){
        const target={link_note:'notes',link_person:'contacts',link_collection_item:'collection_items'}[field.type];
        if(target){
          const raw=value.data?.[field.key],many=Array.isArray(raw),values=many?raw:raw?[raw]:[];
          for(const [i,link] of values.entries()){
            const object=link&&typeof link==='object',id=object?link.id:link;
            if(typeof id!=='string'||!id)throw new Error('A linked collection value needs a record identifier');
            const record=this.store.get(target,id),key='data.'+field.key+(object?(many?'.'+i:'')+'.id':'');
            refs.push({type:target,id,...record?{uid:record.uid}:{},field:key});
          }
        }
      }
    }
    return [...new Map(refs.map(r => [(r.field || '') + '/' + r.type + '/' + r.id, r])).values()];
  }
  execute(request) {
    const { table, operation = 'select', values, filters = [], orders = [], selection = '*', options = {}, single = false, maybeSingle = false, expected = {}, baselines = {} } = request;
    if (!tables.has(table)) throw new Error('Unknown record domain ' + table);
    // Any other name used to fall into the write branch below and rewrite every
    // record of the kind (issue 956); refuse it before anything is read.
    if (!operations.includes(operation)) throw new Error('Unknown operation ' + JSON.stringify(operation) + '. The supported operations are ' + operations.join(', ') + '.');
    // A writer that sends its record under a misnamed field (the assistant's
    // "data" instead of "values") used to crash on the record itself and
    // answer the server's generic sentence, with no hint how to fix the
    // request (#914). Refuse it here, where every writer's request passes.
    if (operation === 'insert' || operation === 'upsert') {
      const records = Array.isArray(values) ? values : [values];
      const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
      if (!records.every(isRecord)) throw new Error((operation === 'insert' ? 'An insert' : 'An upsert') + ' needs its record under "values": an object, or a list of objects.' + ('data' in request ? ' This request sent "data" instead.' : ''));
    }
    checkFilters(filters);
    // One forgotten filter would rewrite or wipe every record of the kind, and
    // the local door has no record-hash guard (assistant writes do), so an
    // update or delete that does not say which records it means is refused
    // before anything is read or written (issue 936).
    if ((operation === 'update' || operation === 'delete') && !filters.length) throw new Error('An update or delete needs a filter that names the records it means, for example '+filterExample);
    // A filter on an embedded column ("contact_groups.is_trashed") waits for
    // the join. Until 6 October 2026 it was checked against the row itself,
    // where that column never is, so a person's Groups tab was always empty.
    const embeds=embedsOf(selection),names=new Set(embeds.map(e=>e.alias)),embedded=f=>{const key=String(f[1]??''),dot=key.indexOf('.');return dot>0&&names.has(key.slice(0,dot));};
    // An update or delete whose filter cannot pick any record is refused before
    // anything is read or written (issue 950); embedded-column filters are left
    // to the embedded-records refusal below.
    const all = this.rows(table);
    if (operation === 'update' || operation === 'delete') checkWriteFilters(table, filters.filter(f => !embedded(f)), all);
    let rows = all.filter(row => filters.every(f => embedded(f) || condition(row, f) === true));
    if (operation !== 'select') {
      if(filters.some(embedded))throw new Error('Filters on embedded records narrow reads only');
      // A delete stamped with the version the screen saw, matched against no
      // record, removed nothing: the record had already gone (another tab or
      // device, a second click). An empty success said "deleted" for a record
      // that was still listed. An unstamped delete (the journal's background
      // cleanup) stays idempotent.
      if(operation==='delete'&&!rows.length&&filters.some(f=>f[0]==='eq'&&f[1]==='id'&&typeof expected[f[2]]==='string'))throw new Error('The record to delete is already gone');
      const privateKeys=/^(access_token|refresh_token|api_key|secret|password|token|token_hash|encrypted_token|credentials)$/i;
      const inspect=value=>{if(value&&typeof value==='object')for(const [key,next] of Object.entries(value)){if(privateKeys.test(key))throw new Error('Connector credentials belong in local device configuration, never synced records');inspect(next);}};inspect(values);
      if (views.has(table)||rows.some(r=>r.native_file&&table==='deadlines')) throw new Error('Derived views are read-only; use the personal obligation operation');
      // The dashboard's own writes arrive while background work (the sync
      // worker, the assistant) owns the workspace. executeAsync takes the lock
      // one level up and retries only its acquisition, so a held workspace
      // delays an edit instead of refusing it. See executeAsync below.
      const holding = request.holdingLock ? run => this.store.snapshot(run) : run => this.store.withLock(() => this.store.snapshot(run));
      // The record an upsert replaces, by its unique key as Postgres reads one:
      // an empty value never equals another, and a missing user_id is the one
      // local owner's. Until 6 October 2026 suppressFactValue, which sends no
      // user_id, filed the same suppression again on every click.
      const unique=String(options.onConflict||'').split(',').map(k=>k.trim()).filter(Boolean),keyed=(r,k)=>k==='user_id'?r[k]??'owner':r[k];
      const existing=value=>value.id?this.store.get(table,value.id):unique.length?this.rows(table).find(r=>unique.every(k=>keyed(value,k)!=null&&keyed(r,k)===keyed(value,k))):undefined;
      rows = holding(() => {
        // ignoreDuplicates is ON CONFLICT DO NOTHING: an existing link keeps its metadata.
        const inputs = operation === 'insert' || operation === 'upsert' ? (Array.isArray(values) ? values : [values]).filter(value => !(operation === 'upsert' && options.ignoreDuplicates && existing(value))) : rows;
        const batchSequence = new Map();
        const changed = inputs.map(value => {
          const old = operation === 'insert' ? null : operation === 'upsert' ? existing(value) : table==='moments'?value:this.store.get(table, value.id);
          if (operation === 'insert' && value.id && this.store.get(table, value.id)) throw new Error('Record already exists');
          if(request.assistant){
            if(old){assertAssistantRecord(this,table,old.id);if(typeof expected[old.id]!=='string'||!expected[old.id].trim())throw Error('Read the current record hash before editing');if(expected[old.id]!==old._hash)this.store.conflict(table,operation==='update'?values:value,old,baselines[old.id]);}
            assertAssistantLinks(this,table,{...old,...(operation==='update'?values:value)});
          }
          if (old && expected[old.id] && expected[old.id] !== old._hash) {
            // The version the writer started from, from the record's own
            // history; the copy the screen sent is used only when the history
            // does not hold it. A list row has no text, so until 16 October
            // 2026 the notebook's processing changing a note's tags got the
            // next save of its text refused under an open editor.
            const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),base=this.store.versionOf(old,expected[old.id])||baselines[old.id];
            const patch=operation==='update'?values:value;
            // Concurrent autosaves of different conversation fields can both
            // advance this display timestamp. It is not authored content.
            if(operation==='delete'||Object.entries(patch).some(([key,next])=>!(table==='contacts'&&key==='conversation_updated_at')&&!same(old[key],next)&&(!base||!same(old[key],base[key]))))this.store.conflict(table,patch,old,base);
          }
          const given = operation === 'delete' ? { removed_at: new Date().toISOString() } : operation === 'update' ? values : value;
          // A moment's dates are kept as ISO 8601 whoever writes them (timestamps.mjs).
          const payload = table === 'moments' ? momentDates(given) : given;
          if(table==='moments'&&operation!=='delete')for(const key of ['happened_at','happened_end'])if(key in given)assertRealDate(key,given[key],'datetime');
          if(table==='event_corrections'&&operation!=='delete')for(const key of ['happened_at','happened_end'])if(given.patch&&key in given.patch)assertRealDate(key,given.patch[key],'datetime');
          if(table==='claims'&&operation!=='delete')assertRealClaimDates({...old,...payload},attribute=>fieldList(this.store.root).canonical(attribute),key=>key in payload&&(!old||payload[key]!==old[key]));
          if(table==='moments'&&operation!=='delete'&&('happened_at' in payload||'happened_end' in payload)){
            // #1032: a moment never ends before it starts; a change of one date is judged against the other as stored.
            const current=operation==='upsert'&&old?(this.rows('moments').find(r=>r.id===old.id)||old):old;
            const merged={...(current||defaults.moments),...payload};
            if(endsBeforeStart(merged.happened_at,merged.happened_end))throw new Error(END_BEFORE_START+'. Choose an end date on or after the start date, or leave it empty.');
          }
          if(table==='moments'&&old){
            // Above every correction already on the moment, removed ones too: the reader applies them all.
            const sequence=Math.max(batchSequence.get(old.id)||0,...this.store.ofType('event_corrections').filter(c=>c.moment_id===old.id).map(c=>Number(c.sequence)||0))+1;
            batchSequence.set(old.id,sequence);
            const correction=this.store.prepare('event_corrections',{moment_id:old.id,patch:payload,sequence,references:[{type:'moments',id:old.id,uid:old.uid}]});
            return correction;
          }
          const record = this.store.prepare(table, { ...(defaults[table] || {}), ...old, ...payload }, old);
          if(table==='event_corrections'&&operation!=='delete'){
            // The same rule for a correction, judged under its real id on the set the reader merges (applyCorrections).
            const dated=p=>p&&('happened_at' in p||'happened_end' in p);
            const touches=dated(record.patch)||dated(old?.patch)||(old&&(old.moment_id!==record.moment_id||old.sequence!==record.sequence));
            const original=touches&&this.store.get('moments',record.moment_id);
            if(original&&!original.removed_at){
              const others=this.store.ofType('event_corrections').filter(c=>c.moment_id===original.id&&c.id!==record.id);
              const merged=momentDates(applyCorrections(original,[...others,record]));
              if(endsBeforeStart(merged.happened_at,merged.happened_end))throw new Error(END_BEFORE_START+'. Choose an end date on or after the start date, or leave it empty.');
            }
          }
          // Opening a person records when (last_viewed_at); that is not a change to them, and is
          // let through for a person saved without a name before the rule. Until issue 266 it was
          // refused, and the first open of such a person ended in this error.
          if(table==='contacts'&&operation!=='delete'&&!(old&&Object.keys(payload).every(key=>key==='last_viewed_at'||key==='id'))&&!(typeof record.name==='string'&&record.name.trim()))throw new Error('A person needs a name. Type their name and save again.');
          if(table==='collections'&&operation!=='delete'&&!(typeof record.name==='string'&&record.name.trim()))throw new Error('A collection needs a name. Type a name and save again.');
          if(table==='contact_groups'&&payload.type&&payload.type!=='contact_groups')record.group_type=payload.type;
          if(table==='contact_group_memberships'&&!record.status_changed_at)record.status_changed_at=record.created_at;
          if(table==='contact_group_memberships'&&(!record.last_movement_at||old&&payload.status&&old.status!==payload.status))record.last_movement_at=record.updated_at;
          // The address the create dialog shows ("/collections/books"), unless
          // another collection already has it; then the record's own id makes it unique.
          if (['collections','contact_groups'].includes(table) && !old) { const plain = readableSlug(record.slug||record.name); record.slug = this.rows(table).some(r => String(r.slug||'').toLowerCase() === plain) ? plain+'-'+record.uid.slice(0,8) : plain; }
          if(table==='collection_items'){
            const collection=this.store.get('collections',record.collection_id);if(!collection)throw new Error('Collection missing');
            const primary=collection.field_schema?.find(f=>f.primary);record.title=primary?String(record.data?.[primary.key]??'Untitled'):record.title||'Untitled';
            for(const field of collection.field_schema||[]){const value=record.data?.[field.key];if(value==null||value==='')continue;if(['number','currency'].includes(field.type)&&!Number.isFinite(Number(value)))throw new Error('Expected a number for '+field.label);if(field.type==='boolean'&&typeof value!=='boolean')throw new Error('Expected true or false for '+field.label);if(field.type==='select'&&field.options?.length&&!field.options.includes(value))throw new Error('Unknown choice for '+field.label);if((field.type==='date'||field.type==='datetime')&&value!==old?.data?.[field.key])assertRealDate(field.label===field.key?field.label:field.label+' ('+field.key+')',value,field.type);}
          }
          record.references = this.references(table, record); return record;
        });
        if((table==='moments'||table==='event_corrections')&&operation!=='delete'){
          // The whole request is judged as the reader will merge it: stored corrections plus this batch's, a record of the same id replacing the stored one.
          for(const id of new Set(changed.map(c=>c.moment_id))){
            const original=this.store.get('moments',id);
            if(!original||original.removed_at)continue;
            const mine=changed.filter(c=>c.moment_id===id),mineIds=new Set(mine.map(c=>c.id));
            if(!mine.some(c=>c.patch&&('happened_at' in c.patch||'happened_end' in c.patch)))continue;
            const others=this.store.ofType('event_corrections').filter(c=>c.moment_id===id&&!mineIds.has(c.id));
            const merged=momentDates(applyCorrections(original,[...others,...mine]));
            if(endsBeforeStart(merged.happened_at,merged.happened_end))throw new Error(END_BEFORE_START+'. Choose an end date on or after the start date, or leave it empty.');
          }
        }
        const gone=operation==='delete'&&table==='contacts'?this.personBelongings(changed.map(c=>c.id)):operation==='delete'&&table==='contact_group_memberships'?this.membershipTwins(changed):[];
        this.store.commit([...changed,...gone]); return table==='moments'?this.rows(table).filter(r=>changed.some(c=>c.id===r.id||c.moment_id===r.id)):changed;
      });
    }
    // Joined before counting when the join decides which rows there are
    // (!inner, a filter on an embedded column); otherwise only the page is joined.
    const early=embeds.some(e=>e.inner)||filters.some(embedded);
    if(early)rows=this.embed(table,rows,embeds,filters.filter(embedded));
    const count = rows.length;
    // Empty values go last ascending and first descending unless nullsFirst
    // says otherwise. Until 6 October 2026 the direction flipped an explicit
    // nullsFirst too, so useClaims listed undated facts before the newest.
    // Each row's values are read once, not once per comparison (half a second
    // for sixteen thousand rows).
    if (orders.length) { const settings = orders.map(([, s]) => ({ descending: s?.ascending === false, nullsFirst: s?.nullsFirst ?? s?.ascending === false }));
      rows = rows.map(r => [r, orders.map(([key]) => getValue(r, key))]).sort((a, b) => { for (let i = 0; i < settings.length; i++) { const av = a[1][i], bv = b[1][i]; if (av == null || bv == null) { if (av == null && bv == null) continue; return (av == null) === settings[i].nullsFirst ? -1 : 1; } const n = compareValues(av, bv); if (n) return settings[i].descending ? -n : n; } return 0; }).map(([r]) => r); }
    if (request.range) rows = rows.slice(request.range[0], request.range[1] + 1);
    if (request.limit !== undefined) rows = rows.slice(0, request.limit);
    if(embeds.length&&!early)rows=this.embed(table,rows,embeds,[]);
    const keep=projection(selection);
    rows = rows.map(r => {
      let result = { ...r, _hash: r._hash || this.store.records.get(table+'/'+r.id)?._hash };
      // A list shows a note's first words, not its text: content_preview and
      // content_length stand in for content where a selection names them.
      if(keep?.has('content_preview')&&typeof r.content==='string'){result.content_preview=r.content.slice(0,400);result.content_length=r.content.length;}
      if(keep)result=Object.fromEntries(Object.entries(result).filter(([key])=>keep.has(key)||key==='content_length'&&keep.has('content_preview')));
      return result;
    });
    if (single && rows.length !== 1) throw new Error('Expected one record');
    if (maybeSingle && rows.length > 1) throw new Error('Ambiguous record query');
    return { data: options.head ? null : single || maybeSingle ? rows[0] || null : rows, count, error: null };
  }
  // What goes with a deleted person, as it did in Menerio: their topics, facts,
  // relationships, group memberships, interactions, documents and fact
  // settings. Notes and timeline events that mention them stay. Until
  // 6 October 2026 only the person went, and their topics and facts stayed
  // behind pointing at no one.
  // Every other membership that shows as one being removed: a merged
  // duplicate's membership of the same group shows as the person they went
  // into once that person's own is gone. Until 7 October 2026 removing
  // someone from a group brought them back as their duplicate.
  membershipTwins(removed){
    const person=memberOf(this.store.list('contacts')),ids=new Set(removed.map(r=>r.id)),keys=new Set(removed.map(r=>r.group_id+'/'+person(r.contact_id))),now=new Date().toISOString();
    return this.store.list('contact_group_memberships').filter(m=>!ids.has(m.id)&&keys.has(m.group_id+'/'+person(m.contact_id))).map(m=>this.store.prepare(m.type,{removed_at:now},m));
  }
  personBelongings(contactIds){
    const ids=new Set(contactIds),now=new Date().toISOString(),out=[],live=type=>this.store.list(type).filter(r=>!r.removed_at);
    const of=r=>ids.has(r.contact_id)||ids.has(r.person_id);
    const topics=live('contact_topics').filter(of),topicIds=new Set(topics.map(t=>t.id));
    const relationships=live('contact_relationships').filter(r=>r.source_type==='contact'&&ids.has(r.source_id)||r.target_type==='contact'&&ids.has(r.target_id));
    for(const r of [...topics,...live('contact_topic_events').filter(e=>topicIds.has(e.topic_id)),...relationships,...live('contact_group_memberships').filter(of),...live('contact_interactions').filter(of),...live('person_documents').filter(of),...live('claims').filter(c=>c.subject_type==='contact'&&ids.has(c.subject_id)),...live('fact_slots').filter(s=>s.subject_type==='contact'&&ids.has(s.subject_id)||ids.has(s.contact_id)),...live('profile_categories').filter(c=>ids.has(c.contact_id))])
      out.push(this.store.prepare(r.type,{removed_at:now},r));
    return out;
  }
  // The write path the dashboard uses. execute() refuses outright when another
  // process holds the workspace, which lost a note edit whenever the sync
  // worker or the assistant happened to be saving. withLockAsync retries the
  // acquisition only: once this callback has started its failure is never
  // replayed, so a half-applied transaction can still never repeat.
  async executeAsync(request, { timeoutMs = 30000, signal } = {}) {
    if ((request.operation || 'select') === 'select') return this.execute(request);
    // The snapshot starts inside the lock, so the rows this write is about are
    // read once and the steps that follow reuse that read.
    return await this.store.withLockAsync(() => this.store.snapshot(() => this.execute({ ...request, holdingLock: true })), { timeoutMs, signal });
  }
  rpc(name, args = {}) {
    // A page loaded before 8 October 2026 still asks by the Lexicon-era name.
    if (name === 'capture_note' || name === 'capture_note_with_lexicon') return this.store.save('notes', { ...args._note, user_id: 'owner' });
    if (name === 'search_contacts_page') {
      // The next page starts after the last one by the same comparison that
      // sorted it. Until 6 October 2026 it was cut by character codes instead,
      // and every capitalised name after a lowercase or accented one (Nina,
      // Otto after Ömer) was never listed.
      const byName = (a, b) => compareValues(String(a.name ?? ''), String(b.name ?? '')) || compareValues(String(a.id), String(b.id));
      const query = String(args.search_text || '').toLowerCase(), all = this.rows('contacts').filter(r => !r.merged_into && r.id !== args.exclude_contact_id && personNames(r).some(n => n.includes(query))).sort(byName);
      const after = all.filter(r => !args.after_id || byName(r, { name: args.after_name, id: args.after_id }) > 0);
      const rows = after.slice(0, args.page_size || 50), last = rows.at(-1); return { rows, total: all.length, next: after.length > rows.length ? { name: last.name, id: last.id } : null };
    }
    // Related Notes on a person's page: the notes actually linked to the
    // person the page has open, by their id. A note is theirs when it carries
    // their id (contact_id/person_id), when processing matched them in it
    // (metadata.matched_people), when one of its typed references names them,
    // or when a person_documents row ties the two together. Until
    // 18 December 2026 it was the name matched as text anywhere in a note, so
    // a profile listed every note whose words merely contained it ("Al" inside
    // "calendar", and every namesake's notes), missed the notes linked to it,
    // and counted trashed ones (#1573).
    if (name === 'notes_mentioning_people') {
      const person = this.relatedNotesPerson(args);
      if (!person) return [];
      const asked = Number(args.p_limit ?? args.limit), limit = asked > 0 ? asked : 100;
      // Every id this person answers to, not just the current one: merging two
      // contacts moves the id and only rewrites typed references, so a note
      // matched before the merge still names a former id in its metadata.
      const ids = new Set(identityIds(person));
      const linked = new Set(this.rows('person_documents').filter(d => d.note_id && (ids.has(d.contact_id) || ids.has(d.person_id))).map(d => d.note_id));
      const matched = note => Array.isArray(note.metadata?.matched_people) && note.metadata.matched_people.some(m => ids.has(m?.contact_id));
      const theirs = note => ids.has(note.contact_id) || ids.has(note.person_id) || linked.has(note.id)
        || matched(note) || (Array.isArray(note.references) ? note.references : []).some(r => r?.type === 'contacts' && ids.has(r.id));
      // rows() leaves out removed records, so trashed and removed notes are
      // gone before the limit cuts the list, never counted against it.
      return this.rows('notes').filter(note => !note.is_trashed && theirs(note))
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .slice(0, limit)
        .map(note => ({ id: note.id, title: note.title ?? null, created_at: note.created_at, metadata: note.metadata ?? null }));
    }
    if(name==='increment_collection_template_usage'){
      // The templates page names the template by its slug (p_slug); until
      // 6 October 2026 that was refused, so using a template always ended in an error.
      const id=args.template_id||args.p_template_id,old=(id&&this.store.get('collection_templates',id))||(args.p_slug?this.rows('collection_templates').find(t=>t.slug===args.p_slug):null);if(!old)throw new Error('Template missing');return this.store.save('collection_templates',{id:old.id,usage_count:(old.usage_count||0)+1});
    }
    if(name==='reassign_contact_topics')return this.store.withLock(()=>{const topics=this.rows('contact_topics').filter(t=>t.contact_id===args.p_source_contact_id).map(t=>this.store.prepare('contact_topics',{contact_id:args.p_target_contact_id,version:(t.version||0)+1},t));for(const t of topics)t.references=this.references(t.type,t);this.store.commit(topics);return {moved:topics.length};});
    if(name==='apply_contact_topic_command')return this.topicCommand(args.p_request_id,args.p_command);
    // The Notes page's four folder operations, on the store's own note_folders rows and the notes'
    // folder_path. Until 27 October 2026 the local notebook answered none of them, so making,
    // renaming or moving a folder in Notes ended in an error toast ("Unimplemented RPC:
    // create_note_folder") and no folder, while the hosted notebook did it (#37). A folder row
    // carries its path and what the store gives every row; the page reads the path alone.
    if(name==='create_note_folder'){
      const path=namedFolder(args.p_path,'A folder needs a name');
      return this.store.withLock(()=>{
        const known=this.savedFolderPaths(),made=folderLine(path).filter(p=>!known.has(p));
        // An existing path is not saved a second time, and a folder deeper than the ones
        // above it brings them with it ("Travel/Japan" also saves "Travel").
        this.store.commit(made.map(p=>this.store.prepare('note_folders',{path:p})));
        return {path,created:made};
      });
    }
    if(name==='rename_note_folder'){
      const from=namedFolder(args.p_old_path,'Name the folder to rename'),to=namedFolder(args.p_new_path,'A folder needs a name');
      return this.store.withLock(()=>this.renameFolderTree(from,to));
    }
    if(name==='move_note_folder'){
      // An empty target parent is the top level, as the page sends it.
      const from=namedFolder(args.p_source_path,'Name the folder to move'),parent=folderPath(args.p_target_parent_path);
      if(underFolder(parent,from))throw new Error('A folder cannot move into itself');
      return this.store.withLock(()=>this.renameFolderTree(from,parent?parent+'/'+from.split('/').pop():from.split('/').pop()));
    }
    // Every folder the notes are filed in becomes a folder the page lists, parents included. A
    // note in the trash is left out, as the hosted notebook's own folder list leaves it out.
    if(name==='reconcile_note_folders')return this.store.withLock(()=>{
      const known=this.savedFolderPaths(),wanted=new Set();
      for(const note of this.rows('notes'))if(!note.is_trashed)for(const path of folderLine(folderPath(note.folder_path)))wanted.add(path);
      const made=[...wanted].filter(path=>!known.has(path)).sort();
      this.store.commit(made.map(path=>this.store.prepare('note_folders',{path})));
      return {created:made};
    });
    if(name==='my_staff_access_log')return [];
    throw new Error('Unimplemented RPC: ' + name);
  }
  // Whose notes Related Notes is about: the live contact the id the page sends
  // belongs to, which after a merge may be the contact that took the id over.
  // A tab opened before 18 December 2026 sends names instead; a name exactly
  // one person goes by stands for that person, and a name two people share, or
  // no one goes by, stands for no one, because a profile may never show a
  // namesake's notes.
  relatedNotesPerson(args) {
    const live = () => this.rows('contacts').filter(c => !c.merged_into);
    const given = args.p_contact_id || args.contact_id || args.p_person_id || args.person_id;
    if (given) return live().find(c => identityIds(c).includes(given)) || { id: given };
    const names = Array.isArray(args.p_names || args.names) ? (args.p_names || args.names) : [];
    const wanted = new Set(names.filter(n => typeof n === 'string' && n.trim()).map(n => n.trim().toLowerCase()));
    if (!wanted.size) return null;
    const found = live().filter(c => personNames(c).some(n => wanted.has(n.trim())));
    return found.length === 1 ? found[0] : null;
  }
  // The folders the store has saved, in the page's path shape.
  savedFolderRows(){return this.rows('note_folders').filter(folder=>folderPath(folder.path));}
  savedFolderPaths(){return new Set(this.savedFolderRows().map(folder=>folderPath(folder.path)));}
  // A rename and a move are one change: the folder, every folder under it and the folder_path of
  // every note in or under it take the new path, together with the new path's missing parents, in
  // one commit under the store's lock. Either all of it applies or none, so a failure can never
  // leave half a renamed tree. Called by rename_note_folder and move_note_folder.
  renameFolderTree(from,to){
    const folders=this.savedFolderRows(),known=new Set(folders.map(folder=>folderPath(folder.path))),notes=this.rows('notes');
    const noteIn=note=>underFolder(folderPath(note.folder_path),from);
    if(!known.has(from)&&!notes.some(noteIn))throw new Error('There is no folder called '+from);
    if(from===to)return {path:to,folders:0,notes:0,created:[]};
    if(underFolder(to,from))throw new Error('A folder cannot move into itself');
    if(known.has(to))throw new Error('A folder called '+to+' already exists');
    const renamed=path=>to+path.slice(from.length);
    const movedFolders=folders.filter(folder=>underFolder(folderPath(folder.path),from))
      .map(folder=>this.store.prepare('note_folders',{path:renamed(folderPath(folder.path))},folder));
    const movedNotes=notes.filter(noteIn).map(note=>this.store.prepare('notes',{folder_path:renamed(folderPath(note.folder_path))},note));
    // The folder is now somewhere else, and the folders above its new place are folders too.
    const have=new Set([...[...known].filter(path=>!underFolder(path,from)),...movedFolders.map(folder=>folder.path)]);
    const added=folderLine(to).slice(0,-1).filter(path=>!have.has(path)).map(path=>this.store.prepare('note_folders',{path}));
    this.store.commit([...movedFolders,...movedNotes,...added]);
    return {path:to,folders:movedFolders.length,notes:movedNotes.length,created:added.map(folder=>folder.path)};
  }
  topicCommand(requestId,command){
    if(!requestId||!command?.action)throw new Error('Invalid topic command');
    const changed=command.action==='update'?command.patch||{}:command;
    if(changed.title!==undefined&&(typeof changed.title!=='string'||!changed.title.trim()||changed.title.trim().length>300))throw new Error('A topic title needs 1 to 300 characters');
    if(changed.mode!==undefined&&!['one_off','recurring'].includes(changed.mode))throw new Error('Choose one-off or recurring');
    if(changed.priority!==undefined&&!['high','normal','low'].includes(changed.priority))throw new Error('Choose high, normal or low priority');
    if(command.discussed_at!==undefined&&(!/(Z|[+-]\d\d:\d\d)$/.test(command.discussed_at)||!Number.isFinite(Date.parse(command.discussed_at))||Date.parse(command.discussed_at)>Date.now()))throw new Error('A discussion date needs a timezone and cannot be in the future');
    return this.store.withLock(()=>{
      const requestHash=hash(command),previous=this.rows('contact_topic_events').find(e=>e.request_id===requestId);
      if(previous){if(previous.request_hash!==requestHash)throw new Error('Command id reused with another request');return {topic:previous.after_state,event_id:previous.id,replayed:true};}
      const old=command.topic_id?this.store.get('contact_topics',command.topic_id):null;
      if(command.action!=='create'&&(!old||old.version!==command.expected_version)){const error=new Error('The topic changed. Reload before applying this action.');error.code='CONFLICT';throw error;}
      let patch={};const now=new Date().toISOString();
      if(command.action==='create'){if(!command.title?.trim())throw new Error('A topic needs a title');patch={contact_id:command.contact_id,title:command.title.trim(),mode:command.mode||'one_off',priority:command.priority||'normal',status:'active',last_discussed_at:null,completed_at:null,archived_at:null};}
      else if(command.action==='update'){if(Object.keys(command.patch||{}).some(k=>!['title','mode','priority'].includes(k)))throw new Error('Unsupported topic field');patch=command.patch;}
      else if(command.action==='discuss')patch={last_discussed_at:command.discussed_at||now,...command.close_after||old.mode==='one_off'?{status:'completed',completed_at:now}:{}};
      else if(command.action==='archive')patch={status:'archived',archived_at:now};
      else if(command.action==='reopen')patch={status:'active',completed_at:null,archived_at:null};
      else if(command.action==='undo'){const event=this.store.get('contact_topic_events',command.event_id);if(!event||event.topic_id!==old.id||event.after_state.version!==old.version)throw new Error('This event cannot be undone after a newer change');patch=event.before_state||{status:'archived',archived_at:now};}
      else throw new Error('Unsupported topic operation');
      const topic=this.store.prepare('contact_topics',{...patch,version:(old?.version||0)+1},old);topic.references=this.references(topic.type,topic);
      const event=this.store.prepare('contact_topic_events',{topic_id:topic.id,request_id:requestId,request_hash:requestHash,action:command.action,before_state:old,after_state:topic,happened_at:now,reverses_event_id:command.action==='undo'?command.event_id:null});
      this.store.commit([topic,event]);return {topic,event_id:event.id,replayed:false};
    });
  }
}
