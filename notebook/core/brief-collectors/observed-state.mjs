// THE OBSERVED STATE OF THE WORLD, collected like any other source (2.0.0-beta.44, ticket 16). It is a
// source only when the person switched on `brief.observed_state` (brief-items.mjs briefSources). It
// reads the hourly copy of the line, never the site (tools/observed-state.js says how), and keeps
// the line exactly as built in its status; it brings no items. The brief prints that line as it is
// (brief-closing.mjs): never reworded, shortened, translated or scored.
import {createRequire} from 'node:module';
const {currentLine}=createRequire(import.meta.url)('../../../tools/observed-state.js');

export const timeoutMs=30000;
export async function collect({now=new Date()}={}){
 const [line]=await currentLine(now);
 return {items:[],status:{line}};
}
