// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';

const queries:any[]=[];
beforeEach(()=>{
 vi.resetModules();localStorage.clear();queries.length=0;
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:any)=>{
  const body=JSON.parse(init.body);queries.push(body);
  const data=body.operation==='upsert'?[{_hash:'h2'}]:[{preferences:{'theme-mode':'dark'},_hash:'h1'}];
  return new Response(JSON.stringify({data}),{status:200});
 }));
});
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

it('loads saved preferences, drops stale durable keys, and saves later durable changes',async()=>{
 localStorage.setItem('theme-old','x');localStorage.setItem('scratch','keep');
 const {hydrateFilePreferences}=await import('./file-preferences');
 await hydrateFilePreferences();
 expect(localStorage.getItem('theme-mode')).toBe('dark');
 expect(localStorage.getItem('theme-old')).toBeNull();
 expect(localStorage.getItem('scratch')).toBe('keep');
 vi.useFakeTimers();
 localStorage.setItem('theme-mode','light');
 localStorage.setItem('scratch','2');
 await vi.advanceTimersByTimeAsync(300);
 const saves=queries.filter(q=>q.operation==='upsert');
 expect(saves).toHaveLength(1);
 expect(saves[0].values.preferences).toEqual({'theme-mode':'light'});
 expect(saves[0].expected).toEqual({'ui-preferences':'h1'});
});

it('keeps which tree sections are open in this browser only, never in the notebook',async()=>{
 localStorage.setItem('godspeed:tree-open:notes','["__favorites__"]');
 const {hydrateFilePreferences}=await import('./file-preferences');
 await hydrateFilePreferences();
 expect(localStorage.getItem('godspeed:tree-open:notes')).toBe('["__favorites__"]');
 vi.useFakeTimers();
 localStorage.setItem('godspeed:tree-open:people','["__all__"]');
 localStorage.setItem('godspeed:tree-open:collection:c1','[]');
 localStorage.removeItem('godspeed:tree-open:notes');
 await vi.advanceTimersByTimeAsync(300);
 expect(queries.filter(q=>q.operation==='upsert')).toHaveLength(0);
});

it('keeps the text of an unsaved note in this browser only, and drops what older versions saved of it',async()=>{
 // 4,360 of the 4,494 versions of one notebook's preferences were the draft of a note, one write per pause in typing.
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:any)=>{
  const body=JSON.parse(init.body);queries.push(body);
  const data=body.operation==='upsert'?[{_hash:'h2'}]:[{preferences:{'theme-mode':'dark','godspeed:unsaved-note:abc':'{"content":"typed"}'},_hash:'h1'}];
  return new Response(JSON.stringify({data}),{status:200});
 }));
 const {hydrateFilePreferences}=await import('./file-preferences');
 await hydrateFilePreferences();
 expect(localStorage.getItem('godspeed:unsaved-note:abc')).toBeNull();
 vi.useFakeTimers();
 localStorage.setItem('godspeed:unsaved-note:def','{"content":"more"}');
 localStorage.removeItem('godspeed:unsaved-note:def');
 await vi.advanceTimersByTimeAsync(300);
 expect(queries.filter(q=>q.operation==='upsert')).toHaveLength(0);
 localStorage.setItem('theme-mode','light');
 await vi.advanceTimersByTimeAsync(300);
 // (Storage's prototype still carries the hooks of the earlier tests' page copies, which save too.)
 const saves=queries.filter(q=>q.operation==='upsert');
 expect(saves.length).toBeGreaterThan(0);
 expect(saves.every(q=>!JSON.stringify(q.values.preferences).includes('unsaved-note'))).toBe(true);
 expect(saves.some(q=>JSON.stringify(q.values.preferences)===JSON.stringify({'theme-mode':'light'}))).toBe(true);
});
