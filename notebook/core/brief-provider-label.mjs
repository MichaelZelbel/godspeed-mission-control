import fs from 'node:fs';
import path from 'node:path';

// THE AI'S NAME, as the person knows it: from the address connected in Settings (.godspeed/provider.json),
// else from the assistant's own settings (Hermes config.yaml, model.provider). Only a host name or a
// known service name, never a path or a key. null when neither says.
const BRANDS={'openrouter.ai':'OpenRouter','api.openai.com':'OpenAI','api.anthropic.com':'Anthropic','generativelanguage.googleapis.com':'Google AI Studio',
 'api.mistral.ai':'Mistral','api.groq.com':'Groq','api.deepseek.com':'DeepSeek','api.together.xyz':'Together AI','api.x.ai':'xAI','api.fireworks.ai':'Fireworks',
 'inference-api.nousresearch.com':'Nous Portal'};
const SERVICES={openrouter:'OpenRouter',openai:'OpenAI','openai-codex':'OpenAI',anthropic:'Anthropic',gemini:'Google AI Studio',google:'Google AI Studio',mistral:'Mistral',
 groq:'Groq',deepseek:'DeepSeek',together:'Together AI',xai:'xAI',nous:'Nous Portal',fireworks:'Fireworks',copilot:'GitHub Copilot'};
export const providerHostnamePattern='[a-z0-9.-]{1,80}';
export const providerBrands=Object.freeze([...new Set([...Object.values(BRANDS),...Object.values(SERVICES)])]);
const providerHostname=new RegExp('^'+providerHostnamePattern+'$');
const readJson=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^﻿/,''));}catch{return null;}};
export function providerOfUrl(url){
 let host;try{host=new URL(String(url||'').trim()).hostname.toLowerCase();}catch{return null;}
 if(!host)return null;
 for(const [known,name] of Object.entries(BRANDS))if(host===known||host.endsWith('.'+known))return name;
 return providerHostname.test(host)?host:null;
}
export function providerOfHermes(home){
 if(!home)return null;
 let text;try{text=fs.readFileSync(path.join(home,'config.yaml'),'utf8');}catch{return null;}
 const block=/^model:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(text)?.[1]||'';
 const name=/^[ \t]+provider:[ \t]*["']?([A-Za-z0-9_.-]+)/m.exec(block)?.[1]?.toLowerCase();
 return name&&Object.hasOwn(SERVICES,name)?SERVICES[name]:null;
}
export function providerLabel(root,env=process.env){
 const saved=readJson(path.join(root,'.godspeed','provider.json'));
 if(saved?.url&&saved?.key&&saved?.model)return providerOfUrl(saved.url);
 const descriptor=readJson(env.GODSPEED_ASSISTANT_CONFIG||path.join(root,'.godspeed','assistant.json'));
 return providerOfHermes(descriptor?.home||env.HERMES_HOME);
}
