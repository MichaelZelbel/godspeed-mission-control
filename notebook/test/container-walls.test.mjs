import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {composeFor} from '../../docker/hostinger/installer/compose.mjs';

// Every file that starts the server image gives its container the same walls: only what the start-up needs,
// and no new privileges. Until 28 December 2026 only docker/compose.yaml had them, so on a rented server the
// assistant's container kept rights it never uses (raw network packets, making devices, new privileges).
const repo=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','..');
const read=file=>fs.readFileSync(path.join(repo,file),'utf8').replace(/\r\n/g,'\n');
// The part of a compose file that belongs to one service, without comments.
function service(text,name){
  const lines=text.split('\n').filter(l=>!/^\s*#/.test(l)),from=lines.findIndex(l=>l==='  '+name+':');
  assert.notEqual(from,-1,'no service '+name);
  const rest=lines.slice(from+1),end=rest.findIndex(l=>/^ {0,2}\S/.test(l));
  return rest.slice(0,end<0?undefined:end).join('\n');
}
function walls(text){
  const list=key=>{const m=text.match(new RegExp('^    '+key+':(?: \\[(.*)\\]|((?:\\n      - .*)+))$','m'));return m?(m[1]!==undefined?m[1].split(','):m[2].split('\n').map(l=>l.replace(/^\s*- /,''))).map(x=>x.trim().replace(/^"|"$/g,'')).filter(Boolean).sort():null;};
  return {cap_drop:list('cap_drop'),cap_add:list('cap_add'),security_opt:list('security_opt')};
}
const wanted={cap_drop:['ALL'],cap_add:['CHOWN','DAC_OVERRIDE','FOWNER','KILL','SETGID','SETUID'],security_opt:['no-new-privileges:true']};

test('every file that starts the server image gives the container the same walls',()=>{
  const files={'docker/compose.yaml':'godspeed','docker/hostinger/compose.yaml':'godspeed','docker/hostinger/one-click.yaml':'godspeed','docker/server/browser-compose-traefik.yaml':'godspeed','docker/full-candidate/compose.yaml':'notebook'};
  for(const [file,name] of Object.entries(files))assert.deepEqual(walls(service(read(file),name)),wanted,file);
  const id='a'.repeat(64);
  for(const proxy of ['traefik','standalone'])assert.deepEqual(walls(service(composeFor({id,callback:'b'.repeat(64)},{origin:'https://example.com/',proxy}),'godspeed')),wanted,'the installer\'s own file, '+proxy);
});
