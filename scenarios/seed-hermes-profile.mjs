import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const entry=process.argv[1]&&path.resolve(process.argv[1]);
const direct=entry===fileURLToPath(import.meta.url);
const nativeInit=process.env.GODSPEED_SCENARIO_HERMES_SNAPSHOTS&&
 entry?.endsWith(path.join('notebook','bin','godspeed.mjs'))&&process.argv[2]==='init';
if(direct||nativeInit){
 const home=direct?process.argv[2]:process.env.HERMES_HOME;
 const {parseDocument}=await import('../notebook/vendor/yaml/index.mjs');
 const file=path.join(home,'config.yaml');
 const before=fs.readFileSync(file,'utf8');
 const doc=parseDocument(before,{merge:true});
 if(doc.errors.length)throw doc.errors[0];
 const oldPlugins=doc.contents?.items?.find(({key})=>key?.value==='plugins');
 const from=oldPlugins?.key.range[0]??before.length;
 const to=oldPlugins?.value?.range[2]??oldPlugins?.key.range[2]??before.length;
 const selection=doc.toJS()?.plugins||{};
 doc.setIn(['plugins','enabled'],[...new Set(['proof-owner-first','proof-owner-second',...(selection.enabled||[])])]);
 doc.setIn(['plugins','disabled'],[...new Set(['godspeed-headache','proof-owner-opt-out',...(selection.disabled||[])])]);
 // Replace only the plugin mapping. Serializing the whole document could change
 // lexical defaults such as Hermes' quoted stt.language.
 doc.get('plugins',true).flow=false;
 const selectionText=doc.toString().match(/^plugins:\s*\n(?:[ \t]+[^\n]*\n)+/m)?.[0];
 if(!selectionText)throw Error('Could not render the seeded Hermes plugin mapping');
 const prefix=before.slice(0,from).replace(/([^\n])$/,'$1\n');
 const tmp=file+'.scenario.tmp';
 fs.writeFileSync(tmp,prefix+selectionText+before.slice(to),{flag:'wx',mode:0o600});
 fs.renameSync(tmp,file);
}
