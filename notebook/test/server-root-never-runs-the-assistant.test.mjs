import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';

// On a rented server the installer starts as root and makes an account for the assistant, which
// owns Hermes and can change every file of it. Root must never start that program: whoever controls
// the account by then would become root. These checks fail when a root step of the server scripts or
// the by-hand guides starts it again. The behaviour itself is tested in kit-bootstrap's test.sh.
const repo=fileURLToPath(new URL('../..',import.meta.url)).replace(/[\\/]$/,'');
const read=rel=>fs.readFileSync(path.join(repo,rel),'utf8');
const code=rel=>read(rel).split('\n').filter(l=>!/^\s*#/.test(l));

test('server/install.sh installs the gateway through kit-bootstrap, never with Hermes started as root',()=>{
  const lines=code('server/install.sh');
  assert.ok(lines.some(l=>/^\s*kb_install_gateway "\$AI_USER"/.test(l)),'the root phase installs the gateway through kb_install_gateway');
  const bad=lines.filter(l=>/gateway install/.test(l));
  assert.deepEqual(bad,[],'no line in the installer runs `hermes gateway install`');
});

test('the Telegram quick way runs Hermes\' Python as the assistant\'s account when the installer is root',()=>{
  const source=read('server/install.sh');
  const fn=source.slice(source.indexOf('telegram_quick() {'),source.indexOf('# The stop itself.'));
  assert.match(fn,/if kb_is_root; then[\s\S]*kb_as_account "\$owner" \d+ "\$py" -B -I "\$hd\/telegram-pairing\.py"/);
  const direct=fn.split('\n').filter(l=>/"\$py" /.test(l)&&!/kb_as_account/.test(l));
  assert.equal(direct.length,1,'the one direct run is in the branch for a non-root account');
  assert.match(fn.slice(0,fn.indexOf(direct[0])),/else\s*$/,'and that run follows the else of the root branch');
});

test('the by-hand guides do not start Hermes as root for the gateway',()=>{
  for(const file of ['server/setup.md','server/steps/build-the-server.md']){
    const text=read(file);
    assert.doesNotMatch(text,/^\s*sudo [^\n]*hermes gateway install/m,file+' has no `sudo ... hermes gateway install`');
    assert.doesNotMatch(text,/^\s*hermes gateway install --system/m,file);
  }
  assert.match(read('server/setup.md'),/KB_HERMES_BIN=\/home\/ai\/\.local\/bin\/hermes kb_install_gateway ai/,'setup.md uses the checked installer from the shared code');
  assert.doesNotMatch(read('server/setup.md'),/-I "\$PYF"|venv\/bin\/python3/,'and no hand-made Python');
  assert.match(read('server/setup.md'),/systemctl show hermes-gateway\.service -p LoadState,ActiveState,SubState/,'and asks systemd whether it runs');
});

// The door script: root never touches a file in the account's home (a link there would hand root's files over).
const bash=process.env.GODSPEED_TEST_BASH||'bash';
const bashOptions={skip:process.platform==='win32'&&!process.env.GODSPEED_TEST_BASH&&'set GODSPEED_TEST_BASH to a bash'};

test('server/open-the-door.sh writes the login file only as the account, with the values on standard input',()=>{
  const lines=code('server/open-the-door.sh');
  assert.deepEqual(lines.filter(l=>/(touch|chown|chmod|sed -i|>>)[^|]*\$ENV_FILE/.test(l)),[],'no root command on the env file');
  assert.ok(lines.some(l=>/kb_as_account_fed "\$AI_USER"/.test(l)),'the account writes it');
  assert.ok(!lines.some(l=>/DOOR_PASSWORD/.test(l)&&/kb_as_account_fed/.test(l)),'the password is not on a command line');
});

test('the dashboard unit has no EnvironmentFile line (systemd would read the account\'s file as root)',()=>{
  assert.deepEqual(code('server/open-the-door.sh').filter(l=>/EnvironmentFile/.test(l)),[],'no EnvironmentFile in the unit text');
  for(const f of ['server/setup.md','server/steps/build-the-server.md'])assert.ok(!/`EnvironmentFile=\/home/.test(read(f)),f+' does not tell people to add it');
});

test('the door\'s login file: three lines once, the others kept, mode 600',bashOptions,()=>{
  const source=read('server/open-the-door.sh');
  const start=source.indexOf('door_write_env() {'),end=source.indexOf('\n}\n',start);
  assert.ok(start>0&&end>start);
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'door-env-'));
  const file=path.join(dir,'.hermes','.env');
  fs.mkdirSync(path.dirname(file));fs.writeFileSync(file,'OTHER=keep\nHERMES_DASHBOARD_BASIC_AUTH_PASSWORD=old\n');
  const run=()=>spawnSync(bash,['-c',source.slice(start,end+3)+'\ndoor_write_env "$1"','_',file],{input:'ann\npw w/+=\nsecret/+=\n',encoding:'utf8'});
  assert.equal(run().status,0);assert.equal(run().status,0);
  const text=fs.readFileSync(file,'utf8');
  assert.equal(text,'OTHER=keep\nHERMES_DASHBOARD_BASIC_AUTH_USERNAME=ann\nHERMES_DASHBOARD_BASIC_AUTH_PASSWORD=pw w/+=\nHERMES_DASHBOARD_BASIC_AUTH_SECRET=secret/+=\n');
  if(process.platform!=='win32')assert.equal((fs.statSync(file).mode&0o777).toString(8),'600');
  fs.rmSync(dir,{recursive:true,force:true});
});
