import fs from 'node:fs';
import path from 'node:path';

// THE ENVIRONMENT A TEST GIVES A PROGRAM IT STARTS (Mission Control, 12 December 2026).
//
// A routine script or the journal started with {...process.env} inherits this computer's own setup:
// its AI settings file (GODSPEED_ASSISTANT_CONFIG), its Hermes home, its AI keys and provider
// addresses, its home folder. On a developer's computer the notice tests then reached a REAL AI
// (a queued notice is worded by the notebook's AI when one is connected). A test never calls a real AI
// or any real service: it costs money, needs the network and gives different results per computer.
// On GitHub's computers no AI is configured, which is why the checks never noticed.
//
// Every program a test starts gets this instead: this computer's variables WITHOUT what reaches an AI
// or an outside service, a home folder inside the test's own folder (next to the assistant home
// given), that assistant home as HERMES_HOME, and an assistant settings file that does not exist (so
// the notebook has no AI and says the plain words). `extra` is applied last: a test that wants an AI
// gives it a stand-in there.
const OUTSIDE=/^(GODSPEED_ASSISTANT_CONFIG|GODSPEED_MODEL_.*|GODSPEED_PROVIDER.*|GODSPEED_AI_.*|HERMES_.*|OPENAI_.*|ANTHROPIC_.*|CLAUDE_.*|OPENROUTER_.*|GEMINI_.*|GOOGLE_.*|AZURE_.*|MISTRAL_.*|GROQ_.*|XAI_.*|DEEPSEEK_.*|TELEGRAM_.*|.*_API_KEY|.*_API_URL|.*_BASE_URL|.*_TOKEN|.*_SECRET|.*_PASSWORD|.*_PROXY|ALL_PROXY|NO_PROXY)$/i;

export function isolatedEnv(assistantHome,extra={}){
 const root=path.dirname(assistantHome),own=path.join(root,'.isolated-home');
 fs.mkdirSync(own,{recursive:true});
 const env={};for(const [name,value] of Object.entries(process.env))if(!OUTSIDE.test(name))env[name]=value;
 Object.assign(env,{
  HOME:own,USERPROFILE:own,APPDATA:path.join(own,'AppData','Roaming'),LOCALAPPDATA:path.join(own,'AppData','Local'),
  XDG_CONFIG_HOME:path.join(own,'.config'),XDG_DATA_HOME:path.join(own,'.local','share'),
  HERMES_HOME:assistantHome,
  GODSPEED_ASSISTANT_CONFIG:path.join(root,'.isolated-no-assistant.json'),
  PYTHONIOENCODING:'utf-8',
 });
 return {...env,...extra};
}
