import fs from 'node:fs';
import path from 'node:path';
import {devicePrivate} from './file-policy.mjs';

// The ONE walk of the files a backup holds, for counting what it needs (archives.mjs) and for copying them
// (records/store.mjs backup), so the two never disagree. It never follows a link: a symbolic link or a Windows
// junction is reported (`link`) and left out of the copy, and the backup lists them in its manifest as
// links_not_copied, as the copy before an update does (update-copy.mjs). Until 28 December 2026 one link anywhere in a saved folder stopped
// every backup with "Archive cannot follow symbolic links", and links are normal there: node_modules/.bin,
// a Python virtual environment, a junction a package manager makes in work/.
// Left out entirely: node_modules (what a package manager can make again, often tens of thousands of files)
// and device-private paths (the assistant's undo archive: never copied, so never counted).
export const skippedInBackup=name=>devicePrivate(name)||/(^|\/)node_modules$/i.test(name);
// Calls `file(name,info)` for each regular file under `name` (itself a file or a folder, relative to `root`, with
// `/`), `directory(name)` for each folder, `link(name)` for each link. A path that is not there is nothing.
export function walkBackup(root,name,visit={}){
  if(skippedInBackup(name))return;
  const at=path.join(root,...name.split('/'));let info;
  try{info=fs.lstatSync(at,{bigint:true});}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return;throw error;}
  if(info.isSymbolicLink()){visit.link?.(name);return;}
  if(info.isDirectory()){
    visit.directory?.(name);
    let children;try{children=fs.readdirSync(at);}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return;throw error;}
    for(const child of children)walkBackup(root,name+'/'+child,visit);
    return;
  }
  if(info.isFile())visit.file?.(name,info);
}
