import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {installedWindowsJournalWorkspace,updateJournalLaunchers} from '../core/journal-launchers.mjs';
import {launchers} from '../../third-party/addons/godspeed-journal/lib/paths.mjs';

test('upgrading the notebook repoints generated Journal launchers and preserves edited ones',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-journal-launchers-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const bin=path.join(home,'.godspeed','bin');
  const addon=version=>path.join(home,'versions',version,'third-party','addons','godspeed-journal');
  const windows={home,platform:'win32'};
  const expected=target=>launchers(target,'win32',{ps1:true});
  const localFile=launcher=>path.join(bin,launcher.name);
  fs.mkdirSync(bin,{recursive:true});
  for(const launcher of expected(path.join(home,'.godspeed-journal','app')))fs.writeFileSync(localFile(launcher),launcher.body);
  updateJournalLaunchers(addon('first'),windows);
  for(const launcher of expected(addon('first')))assert.equal(fs.readFileSync(localFile(launcher),'utf8'),launcher.body);
  const customFile=path.join(bin,'godspeed-journal.ps1'),custom=fs.readFileSync(customFile,'utf8')+'# Owner edit\r\n';
  fs.writeFileSync(customFile,custom);
  updateJournalLaunchers(addon('second'),windows);
  for(const launcher of expected(addon('second'))){
    assert.equal(fs.readFileSync(localFile(launcher),'utf8'),launcher.name.endsWith('.ps1')?custom:launcher.body);
  }
});

test('only the installed Windows workspace and its bundled kit can update launchers',t=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-journal-installed-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const appRoot=path.join(state,'installed'),workspace=path.join(state,'workspace');
  fs.writeFileSync(path.join(state,'installation.json'),JSON.stringify({channel:'full-alpha',appRoot,workspace}));
  const options={platform:'win32',assistantConfig:path.join(state,'assistant.json')},kit=path.join(appRoot,'payload','kit');
  assert.equal(installedWindowsJournalWorkspace(workspace,kit,options),true);
  assert.equal(installedWindowsJournalWorkspace(path.join(state,'other-workspace'),kit,options),false);
  assert.equal(installedWindowsJournalWorkspace(workspace,path.join(state,'dev','kit'),options),false);
});
