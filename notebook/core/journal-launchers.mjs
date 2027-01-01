import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {launchers} from '../../third-party/addons/godspeed-journal/lib/paths.mjs';
import {atomic} from './records/store.mjs';

const sameText = (a,b) => a.replaceAll('\r\n','\n') === b.replaceAll('\r\n','\n');

// Windows starts the notebook from a distinct bundled runtime and passes the
// assistant descriptor from the same installation. A development server
// cannot repoint the person's terminal commands at its checkout.
export function installedWindowsJournalWorkspace(workspace,kit,{platform=process.platform,assistantConfig=process.env.GODSPEED_ASSISTANT_CONFIG}={}) {
  if(platform!=='win32'||!assistantConfig)return false;
  const key=value=>path.resolve(value).toLowerCase();
  try {
    const installed=JSON.parse(fs.readFileSync(path.join(path.dirname(assistantConfig),'installation.json'),'utf8').replace(/^\uFEFF/,''));
    return installed.channel==='full-alpha'&&key(installed.workspace)===key(workspace)&&key(path.join(installed.appRoot,'payload','kit'))===key(kit);
  } catch { return false; }
}

export function updateJournalLaunchers(addon, {home=os.homedir(), platform=process.platform}={}) {
  const legacy=launchers(path.join(home,'.godspeed-journal','app'),platform,{ps1:true});
  const updated=launchers(addon,platform,{ps1:true});
  for (const bin of [path.join(home,'.godspeed','bin'),path.join(home,'.local','bin')]) {
    for (const [index,launcher] of updated.entries()) {
      const file=path.join(bin,launcher.name);
      let existing;try {
        if (!fs.lstatSync(file).isFile()) continue;
        existing=fs.readFileSync(file,'utf8');
      } catch(error) {
        if(error.code==='ENOENT')continue;
        throw error;
      }
      // Repoint only an unmodified launcher created by the Journal installer,
      // or a launcher a previous notebook update already repointed. Its copy
      // of the app stays as it was for a rollback.
      if (!sameText(existing,legacy[index].body) && !packagedLauncher(existing,launcher,addon,platform)) continue;
      if (!sameText(existing,launcher.body)) atomic(file,launcher.body,{mode:launcher.mode});
    }
  }
}

function packagedLauncher(existing,launcher,addon,platform) {
  const lines=existing.split(/\r?\n/);
  const executable=lines.find(line=>/third-party[\\/]addons[\\/]godspeed-journal[\\/]bin[\\/]godspeed-journal\.mjs/.test(line));
  if (!executable) return false;
  const old=executable.match(/["']([^"'\r\n]*[\\/]third-party[\\/]addons[\\/]godspeed-journal)[\\/]bin[\\/]godspeed-journal\.mjs["']/)?.[1];
  if (!old || old===addon) return false;
  const generated=launchers(old,platform,{ps1:true}).find(candidate=>candidate.name===launcher.name);
  return generated && sameText(existing,generated.body);
}
