import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {installStarter} from '../core/starter-workspace.mjs';
const script=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url));
function fixture(config){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-notebook-tool-')),root=path.join(base,'workspace'),home=path.join(base,'assistant');
  installStarter(root);fs.mkdirSync(home,{recursive:true});fs.writeFileSync(path.join(home,'config.yaml'),config);return {root,home};
}
const wire=(root,home)=>{const r=spawnSync(process.execPath,[script,home],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41990',GODSPEED_DEVICE:'local',GODSPEED_COMPUTER:'off'},windowsHide:true});assert.equal(r.status,0,r.stderr);return r;};
const config=home=>fs.readFileSync(path.join(home,'config.yaml'),'utf8');
const entries=text=>text.match(/^  notebook:/gm)?.length||0;
const HOSTED='mcp_servers:\n  notebook:\n    url: https://mcp.menerio.com\n    headers:\n      Authorization: Bearer ${MENERIO_API_KEY}\n';

// #1571: the old hosted notebook as the notebook tool left the chat with no notebook tools.
test('the retired hosted notebook entry is replaced by this notebook, with a copy of the old file kept',()=>{
  const {root,home}=fixture(HOSTED);
  const r=wire(root,home),text=config(home);
  assert.equal(entries(text),1);
  assert.match(text,/^  notebook:\s*\n\s+url: http:\/\/127\.0\.0\.1:41990\/mcp/m);
  assert.doesNotMatch(text,/menerio|MENERIO|Authorization/);
  const copies=fs.readdirSync(path.join(root,'.godspeed','backups')).filter(n=>/^config-before-notebook-wiring-/.test(n));
  assert.equal(copies.length,1);
  assert.match(fs.readFileSync(path.join(root,'.godspeed','backups',copies[0]),'utf8'),/mcp\.menerio\.com/);
  assert.match(r.stderr,/retired hosted notebook/);
});

test('a notebook entry that already points at this notebook is left alone, and wiring twice changes nothing more',()=>{
  const {root,home}=fixture('mcp_servers:\n  notebook:\n    url: http://127.0.0.1:41990/mcp\n');
  wire(root,home);const first=config(home);assert.equal(entries(first),1);assert.match(first,/url: http:\/\/127\.0\.0\.1:41990\/mcp/);
  wire(root,home);assert.equal(config(home),first);
  assert.equal(fs.existsSync(path.join(root,'.godspeed','backups'))&&fs.readdirSync(path.join(root,'.godspeed','backups')).some(n=>/^config-before-notebook-wiring-/.test(n)),false,'no copy when nothing was replaced');
});

test('another address the owner made themselves stays, and is only named',()=>{
  const {root,home}=fixture('mcp_servers:\n  notebook:\n    url: https://notes.example.org/mcp\n');
  const r=wire(root,home);
  assert.equal(entries(config(home)),1);assert.match(config(home),/url: https:\/\/notes\.example\.org\/mcp/);
  assert.match(r.stderr,/notes\.example\.org/);
});
