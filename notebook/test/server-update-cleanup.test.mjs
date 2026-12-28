import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

// godspeed-update (docker/server/update.sh) makes a temporary folder for the release it reads. It must
// remove it when it ends, and end without an error of its own ("work: unbound variable"). The release
// lookups are stood in for; nothing here reaches GitHub or Docker.
const here=path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
const toPosix=file=>file.replace(/\\/g,'/').replace(/^([A-Za-z]):/,(m,d)=>'/'+d.toLowerCase());
const script=toPosix(path.join(here,'..','..','docker','server','update.sh'));
const bash=spawnSync('bash',['-c','echo yes'],{encoding:'utf8'}).stdout.trim()==='yes';

function run(t,args){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-update-cleanup-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const scratch=path.join(root,'tmp'),dir=path.join(root,'server');fs.mkdirSync(scratch);fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,'.env'),'GODSPEED_PORT=1\n');fs.writeFileSync(path.join(dir,'version'),'1.0.0\n');
 const body=`export GODSPEED_UPDATE_LIB=1 GODSPEED_DIR="$DIR" TMPDIR="$SCRATCH"
. "${script}"
id(){ echo 0; }
latest_tag(){ echo v2.0.0; }
read_release_stage(){ VERSION=2.0.0; IMAGE=image:2.0.0; }
running_image(){ echo image:1.0.0; }
download_verified(){ stop 'stand-in: the download did not finish'; }
main ${args}; echo "RESULT $?"`;
 const r=spawnSync('bash',['-c',body],{encoding:'utf8',env:{...process.env,DIR:toPosix(dir),SCRATCH:toPosix(scratch)}});
 return {out:r.stdout+r.stderr,left:fs.readdirSync(scratch)};
}

test('godspeed-update --check removes its temporary folder and ends without an error of its own',{skip:!bash&&'bash is needed'},t=>{
 const r=run(t,'--check');
 assert.match(r.out,/Newest stable: 2\.0\.0/);assert.match(r.out,/RESULT 0/);
 assert.doesNotMatch(r.out,/unbound variable/);assert.deepEqual(r.left,[],'the temporary folder was left behind');
});

test('godspeed-update that stops early (a download that fails) also cleans up',{skip:!bash&&'bash is needed'},t=>{
 const r=run(t,'');
 assert.doesNotMatch(r.out,/unbound variable/);assert.deepEqual(r.left,[],'the temporary folder was left behind');
});
