import fs from 'node:fs';
import path from 'node:path';
import {atomic} from './records/store.mjs';

// THE ONE COMMAND FOR THE NOTEBOOK'S PROGRAM (#1745): `godspeed-notebook addon add wingman`. The
// recipes the assistant follows (add-an-addon, memory-audit, move-godspeed) named a file under
// notebook/bin that is in no folder the assistant is in, and "the Node it was installed with",
// which is not the Node its shell finds first (a system Node 18 on a fresh Ubuntu). The command
// works from any folder, and picks both when it starts, so an update or a way back to the earlier
// version needs no new file: where Godspeed keeps its own folders (.godspeed/integrated-runtime)
// it reads which version is switched in and takes the newest Node it brought; where it does not
// (the Docker server, Windows) the version and Node that wrote it are used, and the wiring at each
// update writes it again. It sets GODSPEED_WORKSPACE to this installation when nothing set it.
//
// A file of that name that is not Godspeed's own is never overwritten.
export const COMMAND_NAME='godspeed-notebook';
const MARK='# godspeed-notebook-command: a Godspeed Mission Control command';
const quote=text=>"'"+String(text).replaceAll("'","'\\''")+"'";

const posix=text=>process.platform==='win32'?String(text).replaceAll('\\','/'):String(text);
export function commandText({root,kit,node}){
 root=posix(root);kit=posix(kit);node=posix(node);
 return [
  '#!/bin/sh',
  MARK,
  '# godspeed-notebook <command>: runs the Godspeed Mission Control program for this installation.',
  '# root: '+root,
  'root='+quote(root),
  'fallback_program='+quote(path.join(kit,'notebook','bin','godspeed.mjs')),
  'fallback_node='+quote(node),
  '[ -n "${GODSPEED_WORKSPACE:-}" ] || GODSPEED_WORKSPACE=$root',
  'export GODSPEED_WORKSPACE',
  'state="$root/.godspeed/integrated-runtime"',
  'program=$fallback_program',
  'node=$fallback_node',
  'version=$(cat "$state/version" 2>/dev/null)',
  'if [ -n "$version" ] && [ -f "$state/versions/$version/notebook/bin/godspeed.mjs" ]; then',
  '  program="$state/versions/$version/notebook/bin/godspeed.mjs"',
  '  best=; best_version=',
  '  for candidate in "$state"/runtime/node-v*/bin/node; do',
  '    [ -x "$candidate" ] || continue',
  '    found=$("$candidate" --version 2>/dev/null) || continue',
  '    found=${found#v}',
  '    if [ -z "$best" ] || [ "$(printf \'%s\\n%s\\n\' "$best_version" "$found" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)" = "$found" ]; then best=$candidate; best_version=$found; fi',
  '  done',
  '  [ -z "$best" ] || node=$best',
  'fi',
  '[ -x "$node" ] || node=node',
  'exec "$node" "$program" "$@"',
  ''
 ].join('\n');
}

// The Windows form: the version and Node that wrote it, rewritten at every update.
export function windowsText(at,{root,kit,node}){
 return 'if not defined GODSPEED_WORKSPACE set "GODSPEED_WORKSPACE='+at(root)+'"\r\n"'+at(node)+'" "'+at(path.join(kit,'notebook','bin','godspeed.mjs'))+'" %*\r\n';
}

const ours=text=>text.includes(MARK);
const rootOf=text=>/^# root: (.*)$/m.exec(text)?.[1];

// Writes the command into `folder`. 'written' (new or ours for this installation, brought up to
// date), 'kept': another file or another installation's command is there and stays.
export function installCommand({folder,root,kit,node}){
 const file=path.join(folder,COMMAND_NAME);
 let current=null;try{current=fs.readFileSync(file,'utf8');}catch{}
 if(current!==null&&!(ours(current)&&rootOf(current)===posix(root)))return {state:'kept',file,own:ours(current)};
 fs.mkdirSync(folder,{recursive:true});
 const text=commandText({root,kit,node});
 if(current!==text)atomic(file,text);
 if(process.platform!=='win32')fs.chmodSync(file,0o755);
 return {state:'written',file};
}
