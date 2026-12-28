import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

// Root must never write, chown, chmod or run anything the assistant's own account can change:
// that account can put a link where a file or folder was, and a fooled assistant would then
// have root change a system file. Nothing here starts a container or touches a real account.
const here=path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
const repo=path.join(here,'..','..');
const read=f=>fs.readFileSync(path.join(repo,f),'utf8');
const toPosix=file=>file.replace(/\\/g,'/').replace(/^([A-Za-z]):/,(m,d)=>'/'+d.toLowerCase());
const bash=spawnSync('bash',['-c','echo yes'],{encoding:'utf8'}).stdout.trim()==='yes';
const installer=toPosix(path.join(repo,'server','install.sh'));

test('the kit in the full image is root\'s, so the entrypoint and setup-code.mjs cannot be rewritten by the assistant',()=>{
 for(const f of ['docker/full-candidate/Dockerfile','docker/full-candidate/Dockerfile.cached']){
  const text=read(f).replace(/^\s*#.*$/gm,'');
  assert.doesNotMatch(text,/chown[^\n]*hermes[^\n]*\/opt\/godspeed\/kit|--chown=hermes[^\n]*\/opt\/godspeed\/kit/,f+' hands the kit to hermes');
  assert.match(text,/chmod -R go-w,a\+rX \/opt\/godspeed\/kit/,f+' does not take write rights away');
 }
});

test('as root, the installer writes nothing in the assistant\'s folder itself',()=>{
 const text=read('server/install.sh');
 const root=text.slice(text.indexOf('# PHASE 1 - as root'),text.indexOf('# PHASE 2 - as the assistant'));
 const code=root.replace(/^\s*#.*$/gm,'');
 assert.doesNotMatch(code,/chown "\$AI_USER"/,'root chowns inside the assistant\'s home');
 assert.doesNotMatch(code,/>\s*"\$(HERMES_LOG|CARRY)"/,'root redirects into a file in the assistant\'s home');
 assert.doesNotMatch(code,/^\s*mkdir -p "\$AI_HOME/m,'root makes a folder in the assistant\'s home');
 assert.doesNotMatch(text,/\/tmp\/agent-cage-selftest\.log/,'root writes a predictable name in /tmp');
});

test('the Telegram lines are written by the account that owns the file, and root only hands the work over',{skip:!bash&&'bash is needed'},t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-root-owned-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const envFile=path.join(dir,'home','.hermes','.env');
 const script=`set -u
chown(){ echo "CHOWN $*"; }
eval "$(sed -n '/^telegram_api() {/,/^# PHASE 1/p' "${installer}")"
# pretend to be root and to have an account to hand the work to
id(){ case "$1" in -u) echo 0;; -un) echo root;; *) command id "$@";; esac; }
su(){ echo "SU $*" | cut -c1-40 >> "$DIR/su.log"; shift 4; bash -c "$1"; }
telegram_write "$ENVFILE" fictionalai 123:fictional-token 555 555; echo "RESULT $?"`;
 const r=spawnSync('bash',['-c',script],{encoding:'utf8',env:{...process.env,ENVFILE:toPosix(envFile),DIR:toPosix(dir)}});
 assert.match(r.stdout,/RESULT 0/,r.stdout+r.stderr);assert.doesNotMatch(r.stdout,/CHOWN/);
 assert.match(fs.readFileSync(path.join(dir,'su.log'),'utf8'),/^SU -s \/bin\/bash fictionalai/,'the work went to the assistant\'s account');
 assert.equal(fs.readFileSync(envFile,'utf8'),'TELEGRAM_BOT_TOKEN=123:fictional-token\nTELEGRAM_ALLOWED_USERS=555\nTELEGRAM_HOME_CHANNEL=555\n');
 if(process.platform!=='win32')assert.equal(fs.statSync(envFile).mode&0o777,0o600);
 assert.equal(r.stdout.includes('fictional-token'),false,'the token is never printed');
});
