#!/usr/bin/env node
// THE WEEKLY COUNT OF MISSED STORIES, AS A COMMAND (2.0.0-beta.44, ticket 13, #1461; core/brief-misses.mjs).
//
//   GODSPEED_WORKSPACE=<mission control> node notebook/scripts/brief-misses.mjs [--days 7] [--area <id>]
//     [--languages en,de,ja] [--json] [--dry-run | --add] [--godspeed <mission control>]
//
// Counts the stories the brief missed in the last --days days (7 unless given), in every area the person
// follows or the one --area names, in each area's languages or those --languages names. A dry run is the
// default: it proposes the source that would have caught each miss and adds none, so the first list can be
// kept and compared later. --add adds them, which is what the "Brief miss count" routine runs on Sundays
// (core/routine-scripts/godspeed_routines.py, brief_misses); the next brief then tells each miss. --json
// prints the whole count as it is kept in its file; without it a few plain lines.
//
// The AI is the person's backup AI when one is connected in Settings (provider-backup.json), else the
// notebook's own (morning-brief.mjs notebookProvider). It never sends anything to anyone.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {scrubCredentials} from '../core/runtime.mjs';
import {countMisses,missProvider,MISS_SEARCHES,MISS_READ_TOKENS,MISS_WRITE_TOKENS} from '../core/brief-misses.mjs';
import {briefAreas} from '../core/brief-world.mjs';
import {notebookProvider} from './morning-brief.mjs';

// The command's words: {days, area, languages, json, add}. A word it does not know is refused.
export function missArgs(argv){
 const out={days:7,area:null,languages:null,json:false,add:false};
 for(let i=0;i<argv.length;i++){
  const word=argv[i],value=()=>{const next=argv[++i];if(next===undefined||next.startsWith('--'))throw Error(word+' needs a value');return next;};
  if(word==='--days'){out.days=Number(value());if(!Number.isInteger(out.days))throw Error('--days is a whole number, like 7');}
  else if(word==='--area')out.area=value();
  else if(word==='--languages')out.languages=value().split(',').map(code=>code.trim()).filter(Boolean);
  else if(word==='--json')out.json=true;
  else if(word==='--add')out.add=true;
  else if(word==='--dry-run')out.add=false;
  else if(word==='--godspeed')value();
  else throw Error('Unknown word '+word+': the words are --days, --area, --languages, --json, --dry-run, --add and --godspeed');
 }
 return out;
}

// The count's few plain lines, for a person reading the command's output.
export function missSummary(count){
 const lines=[(count.dry_run?'A dry run: nothing was added. ':'')+'Missed stories: '+count.misses.length+'.'];
 for(const miss of count.misses){
  const source=miss.source?(miss.source.kind==='search'?'the search "'+miss.source.query+'" ('+miss.source.lang+')':'the feed '+miss.source.url)+(miss.source.added?', added':count.dry_run?', proposed':', not added'):'no new source: '+(miss.no_source||'none was found');
  lines.push('- '+miss.title+' ('+miss.outlet+', '+miss.area+'): '+source+'.');
 }
 lines.push('Searches: '+count.searches.made+' made, '+count.searches.made_this_week+' of '+MISS_SEARCHES+' this week'+(count.searches.left_out?', '+count.searches.left_out+' left out':'')+'.');
 const n=value=>Number(value).toLocaleString('en');
 lines.push('Tokens: '+n(count.tokens.read)+' of '+n(MISS_READ_TOKENS)+' read, '+n(count.tokens.written)+' of '+n(MISS_WRITE_TOKENS)+' written.');
 // Who made it, once: the backup AI, or the note that says the main AI did.
 lines.push(count.note||'Made by your '+count.made_by+' AI.');
 for(const note of [count.results?.note,count.judgment?.error])if(note)lines.push(note);
 return lines.join('\n');
}

export async function runMisses({root,argv=[],now=new Date(),provider=null,search=null}){
 const args=missArgs(argv),store=new Store(path.resolve(root),{device:machineDevice(path.resolve(root)).id});
 // Nothing to count before the person names an area: no AI is asked and no count is kept.
 if(!args.area&&!briefAreas(store).length){const note='No areas to count yet: the brief counts its missed stories once you name the areas you follow.';return {count:null,text:args.json?JSON.stringify({areas:[],misses:[],note}):note};}
 const ai=provider||missProvider(store,{main:notebookProvider(store)});
 if(!ai)throw Error('The count of missed stories has no AI to ask: connect one in Settings, Your AI.');
 const count=await countMisses({store,root:store.root,areas:args.area?[args.area]:null,days:args.days,languages:args.languages,now,provider:ai,search,add:args.add});
 return {count,text:args.json?JSON.stringify(count,null,1):missSummary(count)};
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const at=process.argv.lastIndexOf('--godspeed'),root=(at>0&&process.argv[at+1])||process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 if(!root){console.error('The count of missed stories does not know which mission control to read (GODSPEED_WORKSPACE).');process.exit(2);}
 runMisses({root,argv:process.argv.slice(2)}).then(({text})=>{process.stdout.write(text+'\n');},error=>{console.error(scrubCredentials(String(error?.message||error).split('\n')[0]).slice(0,300));process.exitCode=1;});
}
