// THE COLLECTORS OF THE MORNING BRIEF'S SOURCES (2.0.0-beta.44, ticket 01, #1449; brief-items.mjs
// says what is collected and where it is kept, scripts/brief-collect.mjs runs them).
//
// A collector reads one kind of source. Its module is core/brief-collectors/<kind>.mjs and exports:
//
//   collect({store, query, provider, source, since, now, signal}) -> items[]  or  {items, status}
//   timeoutMs (optional, default 60 seconds)
//
// source is the source's definition (settings record `brief`), since when it was last collected
// well (else a day ago), signal is aborted when its time is up. Each item is {ref?, kind?, at?,
// from?, what, link?}: ref is the item's own id at its source; the runner makes it the shape every
// item shares (brief-items.mjs makeItem), cuts its text and adds the source's note. status is a
// small object of the collector's own (no item text in it) kept beside the source's status in
// status.json. A collector that throws, or runs past its time, fails that source alone: the runner
// records it and the others go on. error.kind (a word such as "needs-sign-in") is recorded as the
// failure's kind, error.message as its one sentence.
//
// A new kind of source is a new file in core/brief-collectors/, found here by its kind's name; no
// list in this file changes.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {allowSourceKind,forgetSourceKind} from './brief-items.mjs';

export const DEFAULT_TIMEOUT_MS=60000;
const KIND=/^[a-z][a-z0-9-]{0,31}$/;
const collectors=new Map();

function collector(kind,module){
 if(typeof module?.collect!=='function')throw Error('A collector for "'+kind+'" needs a collect function');
 const timeoutMs=module.timeoutMs===undefined?DEFAULT_TIMEOUT_MS:Number(module.timeoutMs);
 if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw Error('A collector\'s time limit is a number of milliseconds');
 return Object.freeze({kind,collect:module.collect,timeoutMs});
}

// A collector given in the program itself (a test, an add-on). Returns the way to take it back.
export function registerCollector(kind,module){
 if(!KIND.test(String(kind)))throw Error('A kind of source is named with small letters, digits and dashes');
 collectors.set(kind,collector(kind,module));allowSourceKind(kind);
 return ()=>{collectors.delete(kind);forgetSourceKind(kind);};
}

// The collector of a kind, or null when Godspeed cannot read that kind on this computer.
export async function collectorFor(kind){
 if(!KIND.test(String(kind)))return null;
 if(collectors.has(kind))return collectors.get(kind);
 const file=new URL('./brief-collectors/'+kind+'.mjs',import.meta.url);
 if(!fs.existsSync(fileURLToPath(file)))return null;
 const made=collector(kind,await import(file.href));
 if(!collectors.has(kind))collectors.set(kind,made);
 return collectors.get(kind);
}
