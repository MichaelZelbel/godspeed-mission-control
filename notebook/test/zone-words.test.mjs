// One table of city and country words (core/zone-words.json) and the three places that read it:
// the notebook's findZone, the Telegram setup's find_zone (docker/test/test-telegram-setup.py reads the
// same cases) and the server installer's brief_find_zone (a generated copy inside server/install.sh).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {findZone,validZone,zoneKey,ZONE_WORDS} from '../core/context-setup.mjs';
import {buildBlock,syncedInstaller,BEGIN,END} from '../scripts/sync-zone-words.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const cases=JSON.parse(fs.readFileSync(path.join(here,'fixtures','zone-cases.json'),'utf8'));
const installer=path.join(here,'..','..','server','install.sh');
const REGIONS=['Europe','America','Asia','Africa','Australia','Pacific','Atlantic','Indian'];

test('every value in the table is a real zone of the zone database, every key is folded',()=>{
  assert.ok(Object.keys(ZONE_WORDS).length>400);
  for(const [key,zone] of Object.entries(ZONE_WORDS)){
    assert.ok(validZone(zone)&&REGIONS.includes(zone.split('/')[0]),`${key} -> ${zone}`);
    assert.equal(zoneKey(key),key,`${key} is not folded`);
  }
});

// The same clock all year (Calcutta is an old name for Kolkata): a word may name another zone only when it keeps the same time.
const clock=zone=>[Date.UTC(2026,0,15),Date.UTC(2026,6,15)].map(t=>new Intl.DateTimeFormat('en',{timeZone:zone,timeZoneName:'longOffset'}).format(t)).join('|');
test('no word of the table shadows a city the zone database names with another zone',()=>{
  for(const z of Intl.supportedValuesOf('timeZone')){const parts=z.split('/');if(!REGIONS.includes(parts[0]))continue;const key=zoneKey(parts.at(-1));if(ZONE_WORDS[key]&&ZONE_WORDS[key]!==z)assert.equal(clock(ZONE_WORDS[key]),clock(z),`${key}: ${ZONE_WORDS[key]} is not ${z}`);}
});

test('countries with several zones are not a word on their own, their cities are',()=>{
  for(const word of ['usa','us','united_states','america','canada','australia','brazil','brasil','mexico','indonesia'])assert.equal(ZONE_WORDS[word],undefined,word);
  assert.equal(ZONE_WORDS.sydney??'Australia/Sydney','Australia/Sydney');
});

test('findZone finds the shared cases, with and without accents',()=>{
  for(const [typed,zone] of Object.entries(cases.found))assert.equal(findZone(typed),zone,typed);
  for(const typed of cases.notFound)assert.equal(findZone(typed),null,typed);
  for(const [key,zone] of Object.entries(ZONE_WORDS))assert.equal(findZone(key.replace(/_/g,' ')),zone,key);
  assert.equal(findZone('Asia/Kolkata'),'Asia/Kolkata');
  assert.equal(findZone('Lisbon'),'Europe/Lisbon');
});

test("server/install.sh holds the table's current copy",()=>{
  const text=fs.readFileSync(installer,'utf8');
  assert.ok(text.includes(BEGIN)&&text.includes(END));
  assert.equal(syncedInstaller(text),text,'run node notebook/scripts/sync-zone-words.mjs');
  assert.ok(text.includes(buildBlock()));
});

const bash=spawnSync('bash',['-c','echo ok'],{encoding:'utf8'});
test('the installer\'s brief_find_zone finds the same cases',{skip:bash.status!==0&&'no bash on this computer'},()=>{
  const text=fs.readFileSync(installer,'utf8');
  const block=text.slice(text.indexOf(BEGIN),text.indexOf(END)+END.length);
  const fn=text.slice(text.indexOf('brief_find_zone() {'),text.indexOf('\n}\n',text.indexOf('brief_find_zone() {'))+3);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zone-words-'));
  const script=path.join(dir,'run.sh');
  fs.writeFileSync(script,`${block}\n${fn}\nwhile IFS= read -r line; do if z="$(brief_find_zone "$line")"; then printf '%s\\t%s\\n' "$line" "$z"; else printf '%s\\t-\\n' "$line"; fi; done\n`);
  const typed=[...Object.keys(cases.found).filter(k=>k.trim()===k),...cases.notFound.filter(Boolean),'$(touch x)','.*','*','Mumbai; ls','a'.repeat(100)];
  const out=spawnSync('bash',[script],{input:typed.join('\n')+'\n',encoding:'utf8',cwd:dir});
  assert.equal(out.status,0,out.stderr);
  const got=new Map(out.stdout.split('\n').filter(Boolean).map(l=>l.split('\t')));
  const hasDb=fs.existsSync('/usr/share/zoneinfo/Europe/London')||spawnSync('bash',['-c','test -f /usr/share/zoneinfo/Europe/London']).status===0;
  // Cities only the zone database names (Bogotá, Zürich) need /usr/share/zoneinfo, which Git Bash on Windows lacks.
  for(const [word,zone] of Object.entries(cases.found)){if(word.trim()===word&&(hasDb||ZONE_WORDS[zoneKey(word)]))assert.equal(got.get(word),zone,word);}
  for(const word of cases.notFound.filter(Boolean))assert.equal(got.get(word),'-',word);
  for(const bad of ['$(touch x)','.*','*','Mumbai; ls','a'.repeat(100)])assert.equal(got.get(bad),'-',bad);
  assert.ok(!fs.existsSync(path.join(dir,'x')));
  if(hasDb){
    const more=spawnSync('bash',['-c',`. ${JSON.stringify(script.replace(/\\/g,'/'))} </dev/null; for w in london "New York" Asia/Tokyo "sao paulo" Lisbon; do brief_find_zone "$w"; echo; done`],{encoding:'utf8'});
    assert.equal(more.stdout.trim().split('\n').join(','),'Europe/London,America/New_York,Asia/Tokyo,America/Sao_Paulo,Europe/Lisbon');
  }
  fs.rmSync(dir,{recursive:true,force:true});
});

test('the assistant\'s tool says it takes a zone name and what to do when nothing is found',()=>{
  const mcp=fs.readFileSync(path.join(here,'..','server','mcp.mjs'),'utf8');
  const line=mcp.split('\n').find(l=>l.includes("name:'context_setup'"));
  assert.match(line,/zone name like Asia\/Kolkata/);assert.match(line,/found false, ask for the nearest big city or pass the zone name/);
});
