import fs from 'node:fs';
import {loadSettings} from '../../third-party/addons/godspeed-journal/lib/settings.mjs';
import {serialize} from '../../third-party/addons/godspeed-journal/lib/store.mjs';
import {localPath} from './local-path.mjs';
import {hash} from './records/store.mjs';

const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const kinds = ['start','define','note','done','drop','impact','reopen','met','mark','nudge','evening','weekly'];
const arrayFields = ['done_means','met','missed'];
const textFields = ['task','title','evidence','evidence_id','source','words'];
const timeFields = ['at','written','evidence_at'];
const impactLevels = [1,2,3,4,'1','2','3','4'];
const allowedFields = new Set(['kind','moment','impact',...timeFields,...textFields,...arrayFields]);
const validTimestamp = value => typeof value === 'string' && timestampPattern.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().replace('.000Z','Z') === value.replace('.000Z','Z');
const validText = value => typeof value === 'string' && !value.includes('\0');

export const journalIngestDefinition = {
  name:'journal_ingest',
  description:'Deliver one journal entry already captured by the journal. Keep the same request ID, date and entry when retrying delivery.',
  inputSchema:{
    type:'object',
    required:['request_id','date','entry'],
    additionalProperties:false,
    properties:{
      request_id:{type:'string',format:'uuid'},
      date:{type:'string',format:'date',description:'The entry day in the journal time zone'},
      entry:{
        type:'object',
        required:['at','kind'],
        additionalProperties:false,
        properties:{
          kind:{type:'string',enum:kinds},
          moment:{type:'string',enum:['yes','no']},
          impact:{enum:impactLevels},
          ...Object.fromEntries(timeFields.map(field=>[field,{type:'string',format:'date-time'}])),
          ...Object.fromEntries(textFields.map(field=>[field,{type:'string'}])),
          ...Object.fromEntries(arrayFields.map(field=>[field,{type:'array',items:{type:'string'}}])),
        },
      },
    },
  },
};

function readIfPresent(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function journalEntry({date,entry}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !kinds.includes(entry.kind)) throw Error('Choose a valid journal entry');
  if (!validTimestamp(entry.at)) throw Error('A journal entry needs its original UTC time');
  const day = typeof date === 'string' && dayPattern.test(date) ? new Date(date+'T00:00:00Z') : null;
  const utcDay = Date.parse(entry.at.slice(0,10)+'T00:00:00Z');
  if (!day || !Number.isFinite(day.getTime()) || day.toISOString().slice(0,10) !== date || Math.abs(day.getTime()-utcDay)>86400000) {
    throw Error('The journal day must be a real date for the entry time');
  }
  for (const [field,value] of Object.entries(entry)) {
    const valid = field === 'kind' || (field === 'moment' ? ['yes','no'].includes(value) :
      field === 'impact' ? impactLevels.includes(value) : timeFields.includes(field) ? validTimestamp(value) :
      arrayFields.includes(field) ? Array.isArray(value) && value.every(validText) : validText(value));
    if (!allowedFields.has(field) || !valid) throw Error('The journal entry has an invalid field');
  }
  return entry;
}

export function ingestJournalEntry(store, input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(field=>!['request_id','date','entry'].includes(field))){
    throw Error('Replay the original journal request ID, date and entry');
  }
  const {request_id,date,entry}=input;
  if (typeof request_id !== 'string' || !requestIdPattern.test(request_id)) throw Error('Give the journal entry its original request ID');
  const id=request_id.toLowerCase(),markdown=serialize(journalEntry({date,entry}));
  const file='routines/journal/entries/'+date.replaceAll('-','/')+'/'+id+'.md';
  const receipt='routines/journal/ingest-receipts/'+id+'.json';
  const result={ok:true,request_id:id,file},digest=hash([file,markdown]);
  return store.withLock(()=>{
    const previous=readIfPresent(localPath(store.root,receipt));
    if (previous!==null) {
      if (JSON.parse(previous).digest!==digest) throw Error('That journal request ID was already used for a different entry');
      return result;
    }
    const existing=readIfPresent(localPath(store.root,file));
    if (existing!==null && existing.replaceAll('\r\n','\n')!==markdown) throw Error('A different journal entry already has that request ID');
    if (existing===null && loadSettings(store.root).capture_enabled===false) throw Error('Journal capture is paused');
    // Both files commit through the notebook's recovery journal. A lost
    // response can be replayed after restart without duplicating the entry.
    const items=[{file:receipt,text:JSON.stringify({digest})+'\n'}];
    if (existing===null) items.unshift({file,text:markdown});
    store.publishFiles(items);
    return result;
  });
}
