import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';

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
  assert.match(read('server/setup.md'),/generate_systemd_unit\(system=True, run_as_user="ai"\)/,'setup.md asks the generator, as ai');
  assert.match(read('server/setup.md'),/systemctl show hermes-gateway\.service -p LoadState,ActiveState,SubState/,'and asks systemd whether it runs');
});
