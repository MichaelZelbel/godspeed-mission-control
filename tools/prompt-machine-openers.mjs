import fs from 'node:fs';
import {fileURLToPath} from 'node:url';

const file=fileURLToPath(new URL('./prompt-machine-openers.json',import.meta.url));
const openers=JSON.parse(fs.readFileSync(file,'utf8'));
export const MACHINE_BANNER=new RegExp(openers.machine_banner);
// An assistant's own program also writes in the person's place: a stop hook's feedback, the summary of
// a conversation that ran out of room, the text of a skill, a finished task. Nobody said those words,
// so what such a row's text says is never the person's word. How each of them begins is the data above.
export const PROGRAM_OPENERS=openers.program_openers;
export const writtenByAProgram=text=>{const start=String(text||'').trimStart();return PROGRAM_OPENERS.some(opener=>start.startsWith(opener));};
