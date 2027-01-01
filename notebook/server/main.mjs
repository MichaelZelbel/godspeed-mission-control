import {AddonContinuations,reservedAttempt,listedJob,scopedAction} from './addon-continuations.mjs';
import {addonIdPattern,addonRoute,fileRoute,answerRoute,stopRoute,fileBase,downloadParam,jobScope,JOB_SCOPE_FIELDS,jobScopeKey,sameJobScope} from '../shared/addon-routes.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream';
import os from 'node:os';
import { Store, atomic, hash, sameFile, identityNow } from '../core/records/store.mjs';
import { seed } from '../core/seeds.mjs';
import { SearchIndex, isUnreadable } from '../core/index/search.mjs';
import { MeaningIndex, embeddingConfig, saveEmbeddingConfig, embedder } from '../core/index/meaning.mjs';
import { QueryService } from '../core/query.mjs';
import { Domains } from '../core/domains.mjs';
import { Scheduler } from '../core/jobs/scheduler.mjs';
import {controlRoutine} from '../core/jobs/routine-control.mjs';
import { modelProvider, jobExecutor,hermesProvider,isHermesExecutable,hermesPython,CONNECTION_TEST_BUDGET } from '../core/runtime.mjs';
import {readSavedProvider,savedProviderOrNull} from '../core/saved-provider.mjs';
import {hermesHelper,modelInput,runHermesHelper} from '../core/addon-model.mjs';
import {assistantEnvironment} from '../core/assistant-files.mjs';
import { FileSync } from '../core/sync/git.mjs';
import {conflictView,resolveSavedConflict} from '../core/conflicts.mjs';
import { SyncRunner } from '../core/sync/runner.mjs';
import {GitHubSignIn,connectRecordSync} from '../core/sync/github-sign-in.mjs';
import {Addons,readAdded,watchAdded} from '../core/addons-install.mjs';
import {publicFiles,publicPartFiles,openListedFile,fileHeaders,handOffUpload} from './addon-files.mjs';
import {validJobId,validJobScope} from '../shared/addon-wire.mjs';
import {AddonNotebook,projectPeople} from '../core/addon-notebook.mjs';
import {readField,readListField,writeField,noteOf,listItems} from '../core/addon-fields.mjs';
import {AddonPages} from '../core/addon-pages.mjs';
import { restore } from '../core/archives.mjs';
import {RecoveryRunner} from '../core/recovery-runner.mjs';
import {BackupRunner} from '../core/backup-runner.mjs';
import {BackupSchedule} from '../core/backup-schedule.mjs';
import {FactClosing} from '../core/fact-closing.mjs';
import {JournalMoments} from '../core/journal-moments.mjs';
import {installedWindowsJournalWorkspace,updateJournalLaunchers} from '../core/journal-launchers.mjs';
import {saveConversationState,retainCompletedConversation,bindConversationSession,conversationRuntimeId} from '../core/conversation-state.mjs';
import { importExport,exportRecords } from '../core/import.mjs';
import { kinds,setupResults } from '../core/jobs/scheduler.mjs';
import { MediaSync } from '../core/sync/media.mjs';
import { mcp } from './mcp.mjs';
import {startJournalDelivery} from '../../third-party/addons/godspeed-journal/lib/delivery.mjs';
import {notebookTotals} from './memory-tools.mjs';
import { spawn } from 'node:child_process';
import {ApiKeys,toolScope} from '../core/api-keys.mjs';
import {Telegram} from '../core/telegram.mjs';
import {isProposalRequest} from '../shared/addon-proposal.ts';
import {addonFieldAccess} from '../core/addon-chat.mjs';
import {ADDON_CHAT_FUNCTION,NOTEBOOK_CHAT_FUNCTIONS,RETAINED_NOTEBOOK_CHAT_FUNCTIONS} from '../core/notebook-chat.mjs';
import {savedBriefAnswer} from '../core/briefing.mjs';
import {browserChat} from './browser-chat.mjs';
import {KEPT_FILE} from '../core/ai-failures.mjs';
import {transcribeRecording} from '../core/dictation.mjs';
import {durableRoots,durableFiles} from '../core/file-policy.mjs';
import {watchTree} from '../core/watch-tree.mjs';
import { WebAuth, safeReturn, clientAddress, limitKey, trustedProxies } from './web-auth.mjs';
import { SharedFiles } from '../core/shared-files.mjs';
import { MenerioImport } from './menerio-import.mjs';
import {TelegramConnection} from './telegram-connect.mjs';
import {hermesSettingsFor,connectRoutineAI,disconnectRoutineAI,routineAIStatus,checkRoutineAI,baseAddress,askDirectly,connectPlanMain} from '../core/routine-ai.mjs';
import {withBackup,readBackupEndpoint,backupEntryFor,connectBackupAI,connectHermesBackup,removeBackupAI,backupStatus,fallbackChain} from '../core/backup-ai.mjs';
import {PlanSignIn,PLAN_PROVIDER} from '../core/plan-signin.mjs';
import {voiceStatus,saveVoice} from '../core/voice-replies.mjs';
import {stickerStatus,saveStickers} from '../core/sticker-settings.mjs';
import {telegramInHermes} from '../core/starting-routines.mjs';
import {goalOverview} from '../core/goal-overview.mjs';
import {nativeAgent} from '../core/native-agent.mjs';
import {CHAT_BRAIN_FILE} from '../core/chat-brain.mjs';
import {chatAvailability} from '../core/chat-availability.mjs';
import {NativeScheduler,hermesJobs} from '../core/native-scheduler.mjs';
import {WorkoutsAddon} from '../core/workouts.mjs';
import {enableKinds,readNotebookRoutines} from '../core/notebook-routines.mjs';
import {routineSwitches,setRoutineSwitch} from '../core/routine-switches.mjs';
import {notebookAddress} from '../core/notebook-address.mjs';
import {latestPerDayMetric} from '../core/health-inputs.mjs';
import {PHONE_HEALTH_STATUS,PHONE_HEALTH_RENEW,phoneHealthAnswer} from '../core/phone-health-protocol.mjs';
import {BODY_LIMIT as UPLOAD_LIMIT,ensureToken,renewToken,tokenMatches,tokenDamaged,isUploadShape,pruneRaw,acceptUploadUnderLock} from '../core/phone-health.mjs';
import {recoverPhoneConnection} from '../core/connection-check.mjs';
import {now as clockNow} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';
import {about} from '../core/about.mjs';
import {updateOverview,startUpdate} from '../core/update.mjs';
import {AutomaticUpdate} from '../core/automatic-update.mjs';
import {showCard as showContextCard,readContext,markContext} from '../core/context-setup.mjs';
import {visibleRows} from '../core/visibility.mjs';
import {NoteProcessing} from '../core/processing.mjs';
import {mediaObjectName,mediaFileName} from '../core/media-names.mjs';
import {CARRY_LIMIT,carriedRoot,carryMedia,findMedia,keepMedia,keptHere,keptElsewhere,mediaPresence,missingHere,removeCarried} from '../core/media-store.mjs';
import {retireShares} from '../core/shares.mjs';
import {repairTimelineAtStart} from '../core/due-copy.mjs';
import {takeInWorldAtStart} from '../core/world-retire.mjs';
import {IdentityShelf} from '../core/identity-shelf.mjs';
import {VERSION} from '../core/version.mjs';
import {recordRunningNotebook} from '../core/running-notebook.mjs';
import {HermesUpdate,isScenarioHermesReleaseUrl,updateStatus} from '../core/hermes-update.mjs';
import {HermesLifecycle} from '../core/hermes-lifecycle.mjs';
import {ChatHealth,chatStatus} from '../core/chat-health.mjs';
import {trackAIHealth} from '../core/ai-health.mjs';
import {SETTINGS_ONLY_AI_HELP,SETTINGS_ONLY_AI_STATUS,NO_AI_STATUS,AI_CONNECTION_UNREADABLE_STATUS} from '../core/no-ai.mjs';
import {plainAIError,connectionTestError} from '../core/ai-outcome.mjs';
import {MEDIA_CARRY_MAX_MB,MEDIA_PRESENCE_BATCH_SIZE,MEDIA_UPLOAD_MAX_BYTES,MEDIA_UPLOAD_MAX_MB,MEDIA_UPLOAD_REQUEST_EXTRA_BYTES} from '../shared/media-limits.mjs';
import {spendGuardStatus,saveSpendGuardSettings} from '../core/spend-guard.mjs';
import {sentBrief,sentBriefDays,isDay as isBriefDay,briefToday,KEEP_DAYS as SENT_BRIEF_DAYS} from '../core/brief-sent.mjs';
import {briefNotice} from '../core/brief-failure.mjs';
import {withoutMachinePaths} from '../core/machine-paths.mjs';
import {briefSettingsView,briefSettingsOperation,briefLinkedin} from '../core/brief-settings.mjs';

// A backup AI is another service than the main AI, in Settings and in /backupai alike: when one
// service fails, its other models and keys usually fail with it, and Hermes counts the same service
// behind itself as no backup (core/backup-ai.mjs).
const SAME_SERVICE='That is the service your main AI uses already. A backup steps in when the main AI fails, so it has to be another service.';
const BACKUP_SERVICE='That is the service your backup AI uses. Remove the backup first, or choose another service for your main AI.';
export const startupTrace=(event,now=new Date())=>`${now.toISOString()} startup ${event}`;
export const startupReadiness=publication=>{
  const state={status:503,body:{ready:false}};
  const markReady=()=>{state.status=200;state.body={ready:true};};
  publication.then(markReady,()=>{});
  return state;
};
export const sameService=(one,other)=>!!one?.provider&&!!other?.provider&&one.provider===other.provider&&(one.provider!=='custom'||String(one.base_url||'').replace(/\/+$/,'')===String(other.base_url||'').replace(/\/+$/,''));
const providerView=config=>({configured:true,url:baseAddress(config.url),model:config.model,key:!!config.key});

// What the browser is told each built file is. A module script sent as
// octet-stream is refused outright: the PDF reader's worker (.mjs) was, so
// PDFs could not be read in the notebook until 6 October 2026.
export const staticTypes = { '.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.map':'application/json','.webmanifest':'application/manifest+json','.wasm':'application/wasm','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.txt':'text/plain; charset=utf-8' };
// What an error may tell the browser. The notebook's own refusals are plain
// sentences and pass; a file-system or programming error carries server paths
// and internals, so it is logged and the browser gets a plain sentence instead
// (until 6 October 2026 it got "ENOENT: no such file or directory, open 'C:\Users\...'").
// An absolute path left in a passed message is cut out as well. A drive letter counts only when no
// letter or digit comes before it, so the "s:/" of an https:// address is not a Windows path (#562).
export function userFacing(error, roots = []) {
  if (!(error instanceof Error)) return null;
  const code = String(error.code || '');
  if (error.syscall || /^E[A-Z]{2,}$/.test(code) || /^ERR_/.test(code)) return null;
  // JSON.parse quotes a piece of what it read, which may be a saved file.
  if (error instanceof SyntaxError) return 'The request or a saved file was not valid JSON.';
  if (error instanceof URIError) return 'This address is not valid.';
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError) return null;
  let message = String(error.message || '');
  for (const root of roots.filter(Boolean).sort((a, b) => b.length - a.length)) for (const form of new Set([root, root.replaceAll('\\', '/'), root.replaceAll('\\', '\\\\')])) message = message.split(form).join('[path]');
  message = withoutMachinePaths(message, '[path]');
  return message || null;
}
// The POST routes that act on Hermes' routines; with no verified assistant setup they answer why (#524).
const ASSISTANT_ROUTES=['/api/owner','/api/routines/switch','/api/delivery','/api/setup','/api/jobs/run','/api/jobs/update','/api/jobs/add','/api/brief/settings'];
// What is wrong with assistant.json, in plain words. An empty file still "cannot be read" with the
// original runtime off, as before; with it on, unconnectedAssistant says it is empty (#524, 13 November 2026).
const unreadableAssistant=file=>`The assistant setup in ${file} cannot be read. Run the Godspeed installer again to set up the assistant. Until then the assistant cannot answer.`;
function readAssistant(file){
  let text;try{text=fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');}catch{return {problem:unreadableAssistant(file)};}
  if(!text.trim())return {problem:unreadableAssistant(file),empty:true};
  try{const descriptor=JSON.parse(text);if(descriptor&&typeof descriptor==='object')return {descriptor};}catch{}
  return {problem:unreadableAssistant(file)};
}
// Why the original runtime has no assistant: the setup is not verified, empty, unreadable or missing.
function unconnectedAssistant(file,assistant){
  if(assistant.descriptor)return `The assistant setup in ${file} is not verified, so the assistant is not connected. Run the Godspeed installer again to connect the assistant. Until then the assistant cannot answer.`;
  if(assistant.empty)return `The assistant setup in ${file} is empty. Run the Godspeed installer again to set up the assistant. Until then the assistant cannot answer.`;
  return assistant.problem||`There is no assistant setup at ${file}. Run the Godspeed installer again to set up the assistant. Until then the assistant cannot answer.`;
}
export async function createService({ root, mediaRoot, host = '127.0.0.1', port = 47831, webPort, localPort, token, uiRoot, provider, device = 'local', authNow } = {}) {
  // The store keeps every record in memory and re-reads only the files its
  // watcher names; the index follows the store's changes row by row.
  const store = await Store.open(root,{device,watch:true}), index = new SearchIndex(store,{background:true}), query = new QueryService(store), sync = new FileSync(store);
  index.onUnreadable=(entered,cleared)=>{
    for(const name of entered)console.error('Godspeed Mission Control: search cannot read '+name+'; the other folders are still indexed');
    for(const name of cleared)console.error('Godspeed Mission Control: search can read '+name+' again');
  };
  const readiness=startupReadiness(index.initialPublication);
  index.initialPublication.then(
    ()=>console.error(startupTrace('index-published')),
    error=>console.error(startupTrace('index-publication-failed'),error?.message||error)
  );
  const stopIndexing=store.onChange(({changed,gone})=>{try{index.update(changed);index.forget(gone);}catch{}});
  // A notebook opened without `godspeed.mjs init`, or by a version that ships new starter
  // templates, still gets them; one the owner removed is not put back.
  try{seed(store);}catch(error){console.error('Godspeed Mission Control: the starter templates could not be added:',error.message);}
  // Meaning search, when a service is connected (Settings, or GODSPEED_EMBEDDINGS_*).
  const connectMeaning=config=>{index.meaning?.close();index.meaning=new MeaningIndex(index,{config});};
  connectMeaning(embeddingConfig(store.state));
  const githubSignIn=new GitHubSignIn();
  const addons=new Addons({root,signIn:githubSignIn});
  const addonNotebook=new AddonNotebook({addons});
  const addonStreams=new Map();
  let addonWatcher;
  const closeAddonStreams=()=>{
    addonWatcher?.close();
    addonWatcher=undefined;
    for(const res of addonStreams.keys())res.end();
    addonStreams.clear();
  };
  const publishAddonChange=(streams=addonStreams)=>{
    let ids;
    try{ids=Object.keys(readAdded(root));}catch{return;}
    const message=`data: ${JSON.stringify(ids)}\n\n`;
    for(const [res,authorized] of streams){
      if(authorized())res.write(message);else res.end();
    }
  };
  const streamAddons=(res,authorized)=>{
    if(!addonWatcher){
      addonWatcher=watchAdded(root,()=>publishAddonChange());
      addonWatcher.on('error',closeAddonStreams);
    }
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
    addonStreams.set(res,authorized);
    const heartbeat=setInterval(()=>{
      if(authorized())res.write(': keepalive\n\n');else res.end();
    },15000);
    res.once('close',()=>{
      clearInterval(heartbeat);
      addonStreams.delete(res);
      if(!addonStreams.size)closeAddonStreams();
    });
    publishAddonChange([[res,authorized]]);
  };
  // Late-bound: the doors this reads are made below.
  const pages=new AddonPages({root,ownPorts:()=>[server,webServer,localServer].map(door=>door?.address()?.port).filter(Boolean)});
  const syncNotConnected={state:'not_connected',error:'Sync is not connected, so nothing was synced. Your files are safe on this computer.',detail:'To connect it, open Settings, then Sync and schedule ownership, and press Connect record sync.'};
  const syncRunner=new SyncRunner(root,{onResult:result=>{sync.last=result;atomic(path.join(store.state,'sync-status.json'),JSON.stringify(result));}});
  const providerPath=path.join(store.state,'provider.json');
  // The backup AI the person connected in Settings (core/backup-ai.mjs): the notebook's own calls
  // try the main address first and the backup only when that failed, for that request only. It is
  // read when needed, so connecting or removing it counts from the next request on. A main AI
  // that runs through Hermes needs none of this: Hermes uses its own fallback chain.
  // A backup only Hermes can reach (a ChatGPT plan) is asked through Hermes, which tries its own main
  // AI and then that backup.
  const backupFor=()=>{const saved=readBackupEndpoint(store.state);if(saved){try{return modelProvider(saved);}catch{return null;}}
    try{return routineAI&&fallbackChain(fs.readFileSync(path.join(routineAI.home,'config.yaml'),'utf8')).length?hermesProvider({executable:descriptor.executable,home:descriptor.home,cwd:store.root,sourceRoot:descriptor.sourceRoot}):null;}catch{return null;}};
  const guarded=main=>withBackup(main,backupFor,{state:store.state,model:()=>readBackupEndpoint(store.state)?.model});
  // The saved config the running connection was built from, or null when it was built from anything
  // else (an env address, a Hermes with its own AI, a provider handed in): what a changed file on
  // disk is compared against (#826).
  let savedConfig=null;
  // A saved connection that cannot be read leaves the notebook running with no AI connected, and
  // Settings, Your AI, says so; the file stays for a look (#805). Until then it stopped startup.
  if(!provider){try{const saved=readSavedProvider(providerPath);if(saved){provider=guarded(modelProvider(saved));savedConfig=saved;}}
    catch(error){if(!error.savedProviderLogged)console.error('Godspeed Mission Control: the saved AI connection in '+providerPath+' cannot be read, so no AI is connected from it:',error.message);}}
  provider ||= guarded(modelProvider({url:process.env.GODSPEED_MODEL_URL,key:process.env.GODSPEED_MODEL_KEY,model:process.env.GODSPEED_MODEL}));
  const assistantPath=process.env.GODSPEED_ASSISTANT_CONFIG||path.join(store.state,'assistant.json');
  // Where this notebook really runs from, for the tools (core/running-notebook.mjs): Windows only.
  try{recordRunningNotebook({root:store.root,assistantConfig:process.env.GODSPEED_ASSISTANT_CONFIG});}catch(error){console.error('Godspeed Mission Control: could not record where the notebook runs:',error.message);}
  // An assistant program that is not Hermes, or an assistant.json that cannot be read, leaves the
  // notebook running without its AI and says which setting to change (#506, 13 November 2026);
  // until then it stopped startup, over and over. With the original runtime on, a setup that is
  // missing, unreadable, empty or not verified does the same (#524): the assistant's own parts
  // (its chat, routines, updater, chat check and Workouts) are not built and no routine runs until
  // the setup is fixed and the notebook restarted.
  const originalRuntime=process.env.GODSPEED_ORIGINAL_RUNTIME==='on';
  let assistantProblem=null;
  const assistant=(!provider||originalRuntime)&&fs.existsSync(assistantPath)?readAssistant(assistantPath):{};
  if(!provider&&assistant.descriptor?.verified){const executable=assistant.descriptor.executable||'hermes';
    if(typeof executable==='string'&&isHermesExecutable(executable))provider=hermesProvider({executable,home:assistant.descriptor.home,cwd:store.root,sourceRoot:assistant.descriptor.sourceRoot});
    else assistantProblem=`The assistant program set in ${assistantPath} is "${executable}", which is not Hermes. Set "executable" in that file to your Hermes program (its name is hermes), or run the Godspeed installer again to set up the assistant. Until then the assistant cannot answer.`;}
  else if(!provider&&assistant.problem)assistantProblem=assistant.problem;
  const assistantMissing=originalRuntime&&!assistant.descriptor?.verified;
  if(assistantMissing)assistantProblem=unconnectedAssistant(assistantPath,assistant);
  if(assistantProblem)console.error('Godspeed Mission Control: '+assistantProblem);
  // What the supervisor reads as "alive" (supervisor-health.mjs): an AI call
  // beats while it is inside its own time limit, plus a minute to be stopped.
  let schedulerHeartbeat=new Date().toISOString();const {beatWhile}=await import('../core/supervisor-health.mjs'),beat=()=>{schedulerHeartbeat=new Date().toISOString();};
  if(provider){const connected=provider;provider=Object.assign(async input=>beatWhile(connected(input),beat,{limitMs:(input?.timeout_ms||600000)+60000}),connected);}
  // Every reader of the AI's state reads the newest provider result, refused or an outage (#590).
  provider=trackAIHealth(provider);
  const descriptor=originalRuntime?assistant.descriptor??null:null;
  const discordProvider=()=>{
    const main=assistant.descriptor;
    if(main?.verified)return async ({contract,signal,...payload})=>{
      const request=modelInput({system:contract,prompt:JSON.stringify(payload)});
      const connection=hermesHelper(main,store.state);
      const result=await runHermesHelper({connection,root:store.root,request:{...request,route:'main'},deadline:Date.now()+request.timeout_ms,signal});
      return result.text;
    };
    return modelProvider(readSavedProvider(providerPath)||{url:process.env.GODSPEED_MODEL_URL,key:process.env.GODSPEED_MODEL_KEY,model:process.env.GODSPEED_MODEL});
  };
  const lifecycle=originalRuntime?new HermesLifecycle():null,domains=new Domains(query,{provider,addonNotebook,discordProvider}),recordRoutines=()=>new Scheduler(store,{device,executor:jobExecutor(provider,query),only:NativeScheduler.recordKinds,delivery:'notebook'}),scheduler=assistantMissing?recordRoutines():originalRuntime?new NativeScheduler(store,{...descriptor,device,lifecycle,records:recordRoutines()}):new Scheduler(store,{device,query,executor:jobExecutor(provider,query)});scheduler.onProgress=beat;scheduler.onFailure=error=>console.error('Godspeed Mission Control: a routine could not be created, the next tick tries again:',error.message);
  // The one AI-availability state lives in the provider itself (provider.health(),
  // core/ai-health.mjs), fed by every connection check and every chat or AI action. Nothing here
  // keeps a second answer to whether the AI can be used (#806). These two only pace and share the
  // connection check the chat options route runs, so the chats' one-second reads ask the provider
  // at most once every five seconds.
  let lastChatCheckAt=0,chatAICheck=null;
  let workouts=null;
  const automaticUpdate=new AutomaticUpdate({store,lifecycle,start:()=>startUpdate({root:store.root})});
  domains.assistantProblem=assistantMissing?assistantProblem:null;
  if(originalRuntime&&!assistantMissing){domains.nativeAgent=nativeAgent({...descriptor,cwd:store.root,providerFile:providerPath,keptFile:path.join(store.state,KEPT_FILE),brainFile:path.join(store.state,CHAT_BRAIN_FILE),lifecycle});const scenarioReleaseUrl=process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL;const updater=new HermesUpdate({store,descriptor,ask:askDirectly,lifecycle,releaseUrl:isScenarioHermesReleaseUrl(scenarioReleaseUrl)?scenarioReleaseUrl:undefined});scheduler.updater=updater;scheduler.chatHealth=new ChatHealth({store,descriptor,lifecycle});domains.hermesUpdate=updater;domains.nativeScheduler=scheduler;query.nativeHermesHome=descriptor.home;}
  // The original runtime's chats ask Hermes directly (native-agent.mjs), not through the health
  // tracked provider, so their outcome settles the same one state here: an answering chat is the
  // AI's newest word, and a failed one too, unless the person stopped it (#806).
  if(domains.nativeAgent){const agent=domains.nativeAgent;domains.nativeAgent=async input=>{try{const reply=await agent(input);provider?.record?.();return reply;}catch(error){if(!input?.signal?.aborted)provider?.record?.(error);throw error;}};}
  // Where the routines' AI is set: the Hermes home the routines run in (core/routine-ai.mjs).
  const routineAI=originalRuntime&&descriptor?.verified&&descriptor.home?{home:descriptor.home,state:store.state}:null;
  // An AI connected in Settings for the notebook only, while Hermes, which answers the chats, has no
  // AI of its own: the chats and the card say so, with the step that changes it (#590).
  const settingsOnlyAI=()=>{if(!routineAI||!savedProviderOrNull(providerPath))return false;try{return routineAIStatus(routineAI).source==='none';}catch{return false;}};
  // The saved file is the connection Settings shows (#826): read it the way Settings does. A file
  // that exists but cannot be read makes the one availability 'unreadable'; a file repaired or
  // replaced on disk while the notebook runs is followed, so the chats serve the saved AI again,
  // not the one loaded before the change. No provider call is spent on any of it.
  const readSavedConnection=()=>{
    let saved;try{saved=readSavedProvider(providerPath);}catch{return 'unreadable';}
    // The whole saved object is compared, not a hand-listed subset: every field modelProvider reads
    // (beyond url, key and model: maxTokens, retryWaits, stallWatch) must decide the rebuild (#826).
    // A hand edit that only reorders keys rebuilds needlessly but harmlessly: no provider call.
    if(saved&&savedConfig&&JSON.stringify(saved)!==JSON.stringify(savedConfig)){
      provider=trackAIHealth(guarded(modelProvider(saved)));domains.provider=provider;scheduler.executor=jobExecutor(provider,query);lastChatCheckAt=0;savedConfig=saved;
    }
    return saved;
  };
  // The one availability every surface reads (#806): the provider's newest result, 'none' with no
  // AI connected, or 'unreadable' when the saved connection exists but cannot be read (#826).
  // 'unknown' (connected, nothing asked yet) reads as ready, so a saved working
  // connection and one just connected in Settings are usable before the first check or chat (#764).
  const chatAIAvailability=()=>{if(!domains.provider)return 'none';if(readSavedConnection()==='unreadable')return 'unreadable';const health=provider?.health?.();return chatAvailability(!health||health==='unknown'?'ready':health);};
  const ensureSpendGuard=()=>{
    if(store.get('jobs','spend-guard')||!spendGuardStatus(store,{hermesHome:routineAI?.home}).openrouter_connected)return;
    store.save('jobs',{id:'spend-guard',kind:'spend-guard',owner:store.get('settings','installation')?.owner||store.device,paused:false,state:'pending',next_run:new Date().toISOString(),interval_ms:3600000});
  };
  ensureSpendGuard();
  // A CHATGPT PLAN SIGNED IN FROM SETTINGS (core/plan-signin.mjs), one sign-in for the main AI and the
  // backup alike. Once Hermes holds it, the plan's first model that answers is saved: as the main AI
  // (the notebook's own address then goes, so the notebook, the chat and the routines use the plan),
  // or as the backup.
  const planSignIn=routineAI?new PlanSignIn({executable:descriptor.executable,home:descriptor.home,cwd:store.root,onSignedIn:async as=>{
    const found=await askDirectly({executable:descriptor.executable,home:descriptor.home,cwd:store.root,sourceRoot:descriptor.sourceRoot,route:'plan'});
    if(as==='backup'){connectHermesBackup({home:descriptor.home,state:store.state,entry:{provider:PLAN_PROVIDER,model:found.model},via:'settings'});return found;}
    connectPlanMain({...routineAI,model:found.model});
    try{fs.unlinkSync(providerPath);}catch{}
    const hermes=hermesProvider({executable:descriptor.executable,home:descriptor.home,cwd:store.root,sourceRoot:descriptor.sourceRoot});
    provider=trackAIHealth(hermes);domains.provider=provider;scheduler.executor=jobExecutor(provider,query);lastChatCheckAt=Date.now();savedConfig=null;
    await checkRoutineAI({...routineAI,executable:descriptor.executable,cwd:store.root,sourceRoot:descriptor.sourceRoot});
    return found;
  }}):null;
  domains.sync={reconcile:()=>syncRunner.run(),pendingConflicts:()=>sync.pendingConflicts()};domains.index=index;
  mediaRoot = path.resolve(mediaRoot || path.join(store.state, 'media')); fs.mkdirSync(mediaRoot, { recursive: true });
  domains.mediaRoot=mediaRoot;
  const mediaSync=new MediaSync(store,mediaRoot),pairCodes=new Map(),pairKeysPath=path.join(store.state,'pair-clients.json');
  const carried=carriedRoot(store),media={mediaRoot,carried};
  const carry=()=>{try{carryMedia(media);}catch(e){console.error('Godspeed Mission Control: copying media into the notebook failed:',e);}};
  carry();
  // A paired device's key, kept as its hash with an id, so the owner can list and revoke it.
  // Keys saved before 6 October 2026 were bare hashes; they are read as unnamed keys.
  const pairKeys=(fs.existsSync(pairKeysPath)?JSON.parse(fs.readFileSync(pairKeysPath,'utf8')):[]).map(k=>typeof k==='string'?{id:k.slice(0,16),hash:k,created_at:null}:k);
  const savePairKeys=()=>{atomic(pairKeysPath,JSON.stringify(pairKeys));fs.chmodSync(pairKeysPath,0o600);};
  const instance=hash(store.root).slice(0,24);
  const remote = !['127.0.0.1', '::1', 'localhost'].includes(host);
  if (remote && !token) throw new Error('Remote access requires an access token');
  const auth = new WebAuth(store.state, { token, remote, now: authNow });
  // The web address's own door (webPort, GODSPEED_WEB_PORT). On a server the Linux installer
  // puts HTTPS in front of it, and every visit through it signs in, while the door on `port`
  // stays as it is for the assistant, the routines and the tools on this machine. Until
  // 7 October 2026 a server installed with the Linux installer had only that local door, so
  // its owner could not open the notebook from any other computer or phone. The owner's
  // account is made through a private setup link the installer asks the local door for
  // (/api/login-link), so without a token nothing typed into the web door creates one.
  const web = webPort === undefined || webPort === null ? null : { port: Number(webPort), auth: new WebAuth(store.state, { token, remote: true, now: authNow }) };
  // Health Auto Export uploads (core/phone-health.mjs, issue #214) are taken only where a phone can
  // reach this notebook: a door that faces outside. A Windows or Mac notebook on 127.0.0.1 with no
  // web door offers nothing, and /ingest there is what it was before.
  const phoneUploads=remote||!!web,pruneFailed=()=>console.error('Godspeed Mission Control: expired phone health uploads could not be removed');
  if(phoneUploads){try{ensureToken(store.state);if(tokenDamaged(store.state))console.error('Godspeed Mission Control: the phone health token is damaged, so uploads are off until the address is renewed in Settings');}catch{console.error('Godspeed Mission Control: the phone health token could not be prepared, so uploads are off until the address is renewed in Settings');}try{pruneRaw(store.state);}catch{pruneFailed();}}
  const pruneTimer=phoneUploads?setInterval(()=>{try{pruneRaw(store.state);}catch{pruneFailed();}},3600000):null;pruneTimer?.unref?.();
  // What is no longer true ends on its own (core/fact-closing.mjs): once a day
  // on the machine that runs the routines, and soon after a Menerio import,
  // which copies old values under their old names beside the new ones.
  const factClosing=domains.factClosing=new FactClosing({store,query,device});
  const menerioImport=new MenerioImport(store,mediaRoot,()=>{index.rebuild();factClosing.request();},{beat});
  const telegramConnection=new TelegramConnection({hermes:()=>hermesPython({executable:descriptor?.executable,home:descriptor?.home,sourceRoot:descriptor?.sourceRoot})});
  // A send the person stopped is not a failure: it ends as the plain outcome the chat already shows, never the engine's abort error.
  const stoppedReply=(controller,error)=>controller.signal.aborted?Object.assign(new Error('Reply stopped.'),{status:409}):error;
  const chatRequests=new Map(),recoveryRunner=new RecoveryRunner(store),backupRunner=new BackupRunner(store,mediaRoot);let dictationBusy=false;
  // The page that shows who the assistant is (core/identity-shelf.mjs): who it is, its rules, what
  // it knows about its owner and its skills, with every earlier version. Its assistant's own identity file follows
  // "who it is"; only the assistant this installation connected is meant (assistant.json).
  const assistantHome=()=>{try{const d=JSON.parse(fs.readFileSync(assistantPath,'utf8').replace(/^﻿/,''));return d?.verified&&typeof d.home==='string'?d.home:null;}catch{return null;}};
  const shelf=domains.identity=new IdentityShelf(store,{assistantHome});
  try{shelf.followPersona();}catch{}
  const loginLinks=new Map();
  const apiKeys=new ApiKeys(store);
  // A pairing key lets the other device copy media, nothing else: until 6 October 2026
  // it opened every /api/ route, including queries, sync settings and new pairing codes.
  const pairedMedia = (req, route) => {
    const media = req.method === 'GET' ? route === '/api/media/manifest' || route.startsWith('/api/media/blob/') : req.method === 'POST' && ['/api/media/transfer', '/api/media/tombstone'].includes(route);
    const presented = String(req.headers['x-godspeed-pair-key'] || '');
    return media && !!presented && pairKeys.some(k => !k.revoked_at && k.hash === hash(presented));
  };
  function send(res, status, body, headers = {}) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }); res.end(JSON.stringify(body)); }
  // A file is opened before the reply starts, so a missing one is a 404, and a
  // read that fails halfway ends that one reply. Until 6 October 2026 either
  // stopped the whole server (an 'error' nobody listened for).
  // The phone's upload, read to its limit. Unlike body(), a body over the limit does not destroy the connection (a
  // for-await loop that throws does, and the phone then gets no answer at all, which on Windows is every time): what is
  // over the limit is dropped as it arrives, and rejectOversizedPhoneUpload answers and ends the connection.
  function phoneUploadBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0, finished = false; const chunks = [];
      req.on('data', chunk => { if (finished) return; size += chunk.length; if (size > limit) { finished = true; chunks.length = 0; return reject(new Error('Request is too large')); } chunks.push(chunk); });
      req.once('end', () => { if (!finished) { finished = true; resolve(Buffer.concat(chunks)); } });
      req.once('error', error => { if (!finished) { finished = true; reject(error); } });
      req.once('aborted', () => { if (!finished) { finished = true; reject(new Error('The upload was cut off')); } });
    });
  }
  function rejectOversizedPhoneUpload(req, res) {
    // The answer goes out, then the connection ends, so the unfinished upload cannot hold the server open. The phone
    // is still sending, and Node closes a connection after a "Connection: close" answer at once: with unread bytes in
    // it that is a reset, and the phone never reads the answer (on Windows it never does). So this socket is only
    // half-closed after the answer, what arrives is read and thrown away, and it is destroyed after two seconds.
    const socket = req.socket;
    if (socket) socket.destroySoon = () => socket.end();
    res.once('finish', () => {
      if (!socket) return;
      req.resume();
      const timer = setTimeout(() => socket.destroy(), 2000); timer.unref?.();
      socket.once('close', () => clearTimeout(timer));
    });
    return send(res, 413, {
      error: 'This upload is larger than 20 MB, so it was not kept. In Health Auto Export, turn on Summarize Data for this automation, or choose a shorter Date Range.',
    }, {Connection: 'close'});
  }
  async function sendFile(res, req, file, headers, missing, authorize) {
    let handle; try { handle = typeof file==='string'?await fs.promises.open(file, 'r'):file; } catch { return missing ? missing() : send(res, 404, { error: 'This file is missing.' }); }
    let size;
    try {
      size = (await handle.stat()).size;
      if(authorize&&!authorize()){await handle.close();return missing();}
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
    // A browser may ask for part of a file (`Range: bytes=a-b`, `bytes=a-` or
    // `bytes=-n`): audio and video players scrub by fetching the piece they
    // need, and Safari asks for a byte range before it plays anything, so a
    // server that answers every request with the whole file cannot be played
    // from at all there (#889). A well-formed range the file cannot satisfy,
    // such as a start past its end, is refused with 416 and the file's size;
    // anything else that is not a plain single range (a malformed header,
    // several ranges at once, a start after the end inside the header) is
    // ignored, and the whole file goes out as before, which the standard lets
    // a server do. The access checks ran before sendFile, so a range changes
    // nothing about who may read the file.
    let start = 0, end = size - 1, ranged = false, unsatisfiable = false;
    const asked = /^\s*bytes=(\d*)-(\d*)\s*$/.exec(String(req.headers.range || ''));
    if (asked && size > 0) {
      const a = asked[1], b = asked[2];
      if (a === '' && b !== '') { if (Number(b) > 0) { start = Math.max(0, size - Number(b)); ranged = true; } else unsatisfiable = true; }
      else if (a !== '' && (b === '' || Number(b) >= Number(a))) {
        if (Number(a) < size) { start = Number(a); end = b === '' ? size - 1 : Math.min(Number(b), size - 1); ranged = true; }
        else unsatisfiable = true;
      }
    } else if (asked && size === 0) unsatisfiable = true;
    if (unsatisfiable) { await handle.close().catch(() => {}); return send(res, 416, { error: 'The requested part of this file does not exist.' }, { 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes' }); }
    // The browser can give up on a page file at any moment: before the reply
    // starts, between opening the file and piping it, or part way through.
    // Piping into a reply that is already gone throws
    // (ERR_STREAM_UNABLE_TO_PIPE), and until 21 November 2026 nothing caught
    // that throw in a server process that was not started from main.mjs
    // itself (the screen tests and the layout audit start it that way), so
    // the process ended and every open tab lost the notebook while pages
    // were still loading. The reply is already beyond saving, so it only
    // ends here, and the server answers everyone else.
    if (res.destroyed) { await handle.close().catch(() => {}); return; }
    res.writeHead(ranged ? 206 : 200, { ...headers, ...(ranged ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}), 'Content-Length': ranged ? end - start + 1 : size, 'Accept-Ranges': 'bytes' });
    const stream = ranged ? handle.createReadStream({ start, end }) : handle.createReadStream();
    try { pipeline(stream, res, error => { if (error) res.destroy(); }); }
    catch { stream.destroy(); res.destroy(); await handle.close().catch(() => {}); }
  }
  // A body over the route's limit is given up at the limit. The request itself stays open, so that
  // refuseTooLarge can still answer it (leaving the loop would end the request otherwise).
  async function body(req, limit = 2 * 1024 * 1024) {
    let size = 0; const chunks = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) throw Object.assign(new Error('Request is too large'), { status: 413, tooLarge: 'That is too large to send. The limit here is ' + (limit >= 1048576 ? Math.floor(limit / 1048576) + ' MB.' : limit >= 1024 ? Math.floor(limit / 1024) + ' KB.' : limit + ' bytes.') });
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  // The answer goes out at once, and the rest of the body is read and thrown away before the
  // connection closes. Closing one that still has unread data resets it, and until 28 December 2026
  // the browser then often said the connection failed instead of showing what was wrong. A sender
  // that pauses for three seconds, or goes on for a minute, is cut off.
  async function refuseTooLarge(req, res, sentence) {
    const text = JSON.stringify({ error: sentence });
    res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(text), Connection: 'close' });
    res.write(text);
    let over; const read = new Promise(done => { over = done; }), pause = setTimeout(over, 3000), longest = setTimeout(over, 60000), more = () => pause.refresh();
    for (const event of ['end', 'close', 'error']) req.once(event, over);
    req.on('data', more); req.resume();
    await read;
    req.off('data', more); clearTimeout(pause); clearTimeout(longest); res.end();
  }
  async function multipartFile(req,tooLarge){
    let bytes;
    try{bytes=await body(req,MEDIA_UPLOAD_MAX_BYTES+MEDIA_UPLOAD_REQUEST_EXTRA_BYTES);}
    catch(error){if(error.message==='Request is too large')throw Object.assign(new Error(tooLarge),{status:413,tooLarge});throw error;}
    let form;
    try{
      if(!/^multipart\/form-data(?:;|$)/i.test(req.headers['content-type']||''))throw new Error();
      form=await new Request('http://localhost/',{method:'POST',headers:{'content-type':req.headers['content-type']},body:bytes}).formData();
    }catch{throw Object.assign(new Error('That upload could not be read.'),{status:400});}
    const [file,...extra]=form.getAll('file');
    if(!(file instanceof Blob)||extra.length)throw Object.assign(new Error('Choose one file to upload.'),{status:400});
    if(file.size>MEDIA_UPLOAD_MAX_BYTES)throw Object.assign(new Error(tooLarge),{status:413});
    return {form,file};
  }
  function addonUploadInput(form){
    const input={},entries=[...form.entries()].filter(([key])=>key!=='file');
    if(entries.length>8)throw Object.assign(new Error('That upload has too many details.'),{status:400});
    for(const [key,value] of entries){
      if(!addonIdPattern.test(key)||typeof value!=='string'||value.length>1000||Object.hasOwn(input,key)){
        throw Object.assign(new Error('That upload has invalid details.'),{status:400});
      }
      input[key]=value;
    }
    return input;
  }

  // Acknowledged jobs can be followed by the button that started them until the notebook restarts.
  const acknowledgedJobs=new Map();
  const startingJobs=new Map();
  const continuations=new AddonContinuations(store,addonNotebook);
  await continuations.retireInstallations();
  async function scopedJob(res,addonId,pageId,scope,jobId,request,missing){
    if(typeof pageId!=='string'||!addonIdPattern.test(pageId)||!validJobId(jobId)||!validJobScope(scope))return missing();
    const stop=request?.kind==='stop';
    const observeContinuation=()=>continuations.observe(addonId,pageId,scope,jobId,request).then(reply=>send(res,200,reply));
    if(request?.kind==='answer'||request?.phase!==undefined||reservedAttempt(jobId)||continuations.read(continuations.file(addonId,pageId,scope))?.job===jobId)
      return observeContinuation();
    const needsContinuation=page=>scopedAction(page,scope)?.continuable&&
      listedJob(page,scope)!==jobId;
    const installed=addonNotebook.installed(addonId);
    if(!installed)return missing();
    const revision=addonNotebook.revision(installed);
    const sameInstallation=()=>{
      const found=addonNotebook.installed(addonId);
      return found&&addonNotebook.revision(found)===revision;
    };
    if(stop||scopedAction(addonNotebook.latestPage(addonId,pageId),scope)?.continuable){
      const fresh=await addonNotebook.page(addonId,pageId,{strict:true});
      if(needsContinuation(fresh))return observeContinuation();
      if(listedJob(fresh,scope)!==jobId||!sameInstallation())return missing();
    }
    // Poll the installed add-on directly. A listing already accepted by the
    // notebook can identify the button or a temporary failure for a listed job.
    const page=addonNotebook.latestPage(addonId,pageId);
    const listed=listedJob(page,scope)===jobId;
    if(stop&&!listed)return missing();
    if(!stop&&page?.jobs?.some(entry=>entry.job===jobId&&!sameJobScope(entry,scope)))return missing();
    const acknowledged=acknowledgedJobs.get(jobScopeKey(addonId,pageId,scope));
    const known=acknowledged?.job===jobId&&acknowledged.revision===revision;
    if(!stop&&!listed&&!known){
      for(const attempt of acknowledgedJobs.values()){
        if(attempt.addonId===addonId&&attempt.revision===revision&&attempt.job===jobId)return missing();
      }
    }
    let answer=await addonNotebook.job(addonId,jobId,{managed:true,stop});
    if(!sameInstallation())return missing();
    if(!answer||answer.job&&answer.job!==jobId){
      if(listed)return send(res,503,{error:'The add-on could not report this job yet.'});
      if(!known)return missing();
      answer={state:'failed',message:'The add-on did not answer.',refresh:false};
    }
    if(known&&acknowledged.state==='working')acknowledged.state=answer.state;
    return send(res,200,answer);
  }
  const sharedProxies = trustedProxies();
  const sharedFiles = new SharedFiles({ root, address: req => limitKey(clientAddress(req, sharedProxies)), stallMs: Number(process.env.GODSPEED_SHARED_FILE_STALL_MS) || undefined });
  uiRoot = path.resolve(uiRoot || fileURLToPath(new URL('../ui/dist', import.meta.url)));
  // The Host and Origin rules every door applies to a visit, the upgrade into an add-on's page included.
  const refusedVisit = (remote, req, route) => {
    const hostName = (req.headers.host || '').split(':')[0];
    if (!remote && !['localhost', '127.0.0.1', '[', '::1'].includes(hostName)) return 'Unrecognized local host';
    // An Origin that is not an address ("null" from a sandboxed page) is cross-site too.
    // One exception: Continue on a one-time sign-in page. A browser sends "null"
    // with a form whose page said no-referrer, which that page did until
    // 16 October 2026, so every link the bot handed out was refused; the
    // single-use code in the address is the credential there, not a session.
    const signInPress = req.method === 'POST' && route.startsWith('/login/') && req.headers.origin === 'null';
    if (req.headers.origin && !signInPress) { let from = null; try { from = new URL(req.headers.origin).host; } catch {} if (from !== req.headers.host) return 'Cross-site requests are refused'; }
    return null;
  };
  // A browser marks a page load, a frame or a form post as a document navigation. The MCP door (/mcp) reads any body as JSON and takes the session cookie too, so it is guarded like /api/. The notebook's own screens
  // call the API with fetch(), which is never one, so any change to the API that arrives as a navigation is a form
  // posted from some page on this address (a clipped web page, say) and is refused before its body is read. Programs
  // such as the Telegram runner and the command line send no Sec-Fetch headers and are not touched. The one-time
  // sign-in page (/login/<code>) is a real form target, and it is not under /api/.
  const formNavigation = (req, route) => {
    if (!(route.startsWith('/api/') || route === '/mcp') || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return false;
    const mode = String(req.headers['sec-fetch-mode'] || '').toLowerCase(), dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
    return mode === 'navigate' || ['document', 'iframe', 'frame'].includes(dest);
  };
  // One handler for both doors; `remote` and `auth` are the door's own.
  const handle = (remote, auth, onWebDoor = false) => async (req, res) => {
    const addonSession = req => auth.remote ? 'web:'+hash(auth.cookie(req)) : 'local';
    const authorized = (req, route) => auth.authorized(req) || pairedMedia(req, route);
    try {
      const url = new URL(req.url, 'http://localhost'), route = url.pathname;
      const refused = refusedVisit(remote, req, route);
      if (refused) return send(res, 403, { error: refused });
      if (formNavigation(req, route)) return send(res, 403, { error: 'A form post cannot change the notebook.' });
      // A one-time sign-in link opens a page with one button, and only pressing
      // it (a POST) uses the link. Until 6 October 2026 any GET used it, so
      // Telegram's link-preview fetcher got the session and the owner's tap failed.
      // The page's own form must carry its origin (same-origin), and the code in
      // its address still never goes to another site.
      // An add-on's page (core/addon-pages.mjs) is reached only by a visit this door counts as signed in; an unsigned one learns nothing of which pages exist.
      // A file an add-on offers under a link that ends (core/shared-files.mjs): no sign-in, the token in the address is the key.
      if(route==='/shared-file'||route.startsWith('/shared-file/'))return await sharedFiles.serve(req,res,route.length>12?route:'/shared-file/');
      if(route==='/addons'||route.startsWith('/addons/')){
        if(!authorized(req,route)){
          if(req.method==='GET'||req.method==='HEAD'){res.writeHead(303,{Location:'/setup?next='+encodeURIComponent(route+url.search),'Cache-Control':'no-store'});return res.end();}
          return send(res,401,{error:'Sign in to continue.',code:auth.cookie(req)?'SESSION_EXPIRED':'SIGN_IN_REQUIRED'});
        }
        return pages.route(req,res);
      }
      if(route.startsWith('/login/')){
        const code=route.slice(7),expiry=loginLinks.get(code),page=(status,{title,text,button,link})=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"});res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="'+(store.get('settings','ui-preferences')?.preferences?.theme==='light'?'light':'dark')+'"><title>Godspeed Mission Control</title><style>body{font-family:system-ui,sans-serif;background:hsl(222 30% 8%);color:hsl(220 15% 90%);margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem;box-sizing:border-box;line-height:1.5}main{max-width:28rem;width:100%;padding:2rem;border-radius:.75rem;border:1px solid hsl(220 15% 90%/.2);background:hsl(222 30% 11%)}p.brand{margin:0 0 1rem;font-size:.85rem;opacity:.7}h1{font-size:1.3rem;margin:0 0 .75rem}p{margin:0 0 1.25rem}.go{display:inline-block;font-size:1.05rem;padding:.6rem 1.4rem;border:0;border-radius:.5rem;background:hsl(217 75% 58%);color:#fff;text-decoration:none;cursor:pointer}'+(store.get('settings','ui-preferences')?.preferences?.theme==='light'?'body{background:hsl(216 43% 97%);color:hsl(225 62% 12%)}main{background:#fff;border-color:hsl(225 62% 12%/.2)}.go{background:hsl(220 70% 45%)}':'')+'</style><body><main><p class="brand">Godspeed Mission Control</p><h1>'+title+'</h1>'+(text?'<p>'+text+'</p>':'')+(button?'<form method="post"><button type="submit" class="go">Continue</button></form>':'')+(link?'<a class="go" href="'+link.href+'">'+link.label+'</a>':'')+'</main></body></html>');};
        if(!expiry||expiry<Date.now())return page(401,{title:'This sign-in link expired or was already used.',text:'Each sign-in link works once, for five minutes.',link:{href:'/dashboard',label:'Go to your notebook'}});
        if(req.method!=='POST')return page(200,{title:'Open your Godspeed Mission Control',button:true});
        loginLinks.delete(code);
        if(!auth.configured()) { res.writeHead(303,{'Location':auth.invite().path,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});return res.end(); }
        const destination=safeReturn(url.searchParams.get('next')||'/dashboard');
        res.writeHead(303,{'Location':destination,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':auth.startSession(auth.read())});return res.end();
      }
      if (route.startsWith('/api/auth/') || route === '/api/login' || route === '/api/logout') {
        const input = req.method === 'POST' ? JSON.parse(await body(req, 8192)) : {};
        const result = await auth.handle(route,req,input), cookie = result.cookie;delete result.cookie;
        return send(res,200,result,cookie?{'Set-Cookie':cookie}:{});
      }
      if(route==='/api/pair/claim'&&req.method==='POST'){
        const input=JSON.parse(await body(req,1024)),expires=pairCodes.get(input.code);if(!expires||expires<Date.now())return send(res,401,{error:'Pairing code expired or was already used'});
        pairCodes.delete(input.code);const key=randomBytes(32).toString('hex');pairKeys.push({id:randomBytes(8).toString('hex'),hash:hash(key),created_at:new Date().toISOString()});savePairKeys();return send(res,200,{key,device});
      }
      if (route === '/health') return send(res, 200, { ok: true, format: 1, version: VERSION,instance,scheduler_heartbeat:schedulerHeartbeat,chat:chatStatus(store) });
      if (route === '/ready') return send(res,readiness.status,readiness.body);
      // The token in this address is the phone's credential, so nothing on this path reaches the
      // generic catch below, which logs the address; no line here carries the token, a health
      // value or the sender's address.
      if(phoneUploads&&(route==='/ingest'||route.startsWith('/ingest/'))){
        if(route==='/ingest/health'&&req.method==='GET')return send(res,200,{ok:true});
        if(req.method!=='POST'||route.slice(8).includes('/')||!tokenMatches(store.state,route.slice(8)))return send(res,404,{error:'Not found'});
        try{
          if(Number(req.headers['content-length'])>UPLOAD_LIMIT)return rejectOversizedPhoneUpload(req,res);
          if(menerioImport.mutating)return send(res,503,{error:'Try again soon'});
          let upload;
          try{upload=JSON.parse(await phoneUploadBody(req,UPLOAD_LIMIT));}
          catch(error){
            if(error.message==='Request is too large')return rejectOversizedPhoneUpload(req,res);
            return send(res,400,{error:'Not JSON'});
          }
          // A renewal while the body was on its way revokes this address at once, so the token is checked again before anything is stored.
          if(!tokenMatches(store.state,route.slice(8)))return send(res,404,{error:'Not found'});
          const data=upload?.data;
          if(!isUploadShape(data))return send(res,400,{error:'Not a Health Auto Export upload'});
          // Another program (the sync, a command, the backup) may be saving the workspace for a moment. The receiver waits up to
          // 2.5 seconds for it; if it is still busy the phone is told to try again soon (503), and nothing is stored or logged as lost.
          // The address is checked again once the lock is ours: a renewal while this waited revokes it.
          let entered=false,result;
          try{result=await store.withLockAsync(()=>{entered=true;return tokenMatches(store.state,route.slice(8))?acceptUploadUnderLock(store,data):null;},{timeoutMs:2500});}
          catch(error){if(!entered)return send(res,503,{error:'The notebook is busy saving something else, so this upload was not kept. Please try again in a few seconds.'},{'Retry-After':'3'});throw error;}
          if(!result)return send(res,404,{error:'Not found'});
          const {left_out=[]}=result;
          const now=clockNow(),timezone=store.get('settings','installation')?.timezone||'UTC',day=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
          try{await recoverPhoneConnection({store,day,now:()=>now});}catch{console.error('Godspeed Mission Control: the phone health connection could not be marked recovered; the daily check will try again');}
          // Numbers whose unit is not known are left out, never guessed; the phone's answer and this line say which kind (no value, no address).
          if(left_out.length)console.error('Godspeed Mission Control: a phone upload had numbers in a unit it does not know, left out: '+left_out.map(item=>item.metric+' in '+JSON.stringify(item.units)).join(', '));
          return send(res,200,{ok:true,...(left_out.length?{left_out}:{})});
        }catch(error){
          if(error.retained){const problem=error.receiptFailed?'could not update its connection receipt':`could not be turned into day records: ${error.message}; the rollback also failed: ${error.rollbackMessage}`;console.error('Godspeed Mission Control: a phone upload is kept but '+problem);return send(res,202,{ok:true,pending:true});}console.error('Godspeed Mission Control: a phone upload was not kept: '+error.message);return send(res,500,{error:'Not kept'});}
      }
      if(route==='/api/shared-note'&&req.method==='GET'){const share=query.rows('shared_notes').find(s=>s.share_token===url.searchParams.get('token')&&s.is_active),note=share&&store.get('notes',share.note_id);if(!note||note.removed_at||note.is_trashed)return send(res,404,{error:'This share is unavailable'});return send(res,200,{title:note.title,content:note.content,tags:note.tags,entity_type:note.entity_type,created_at:note.created_at,updated_at:note.updated_at});}
      if (route.startsWith('/api/') && !authorized(req, route)) return send(res, 401, { error: 'Sign in to continue.', code: auth.cookie(req)?'SESSION_EXPIRED':'SIGN_IN_REQUIRED' });
      if(route==='/api/menerio/import'){
        if(!auth.authorized(req))return send(res,403,{error:'Sign in as the server owner to import.'});
        if(req.method==='GET')return send(res,200,menerioImport.status());
        if(req.method==='POST')return send(res,202,{job:await menerioImport.start(JSON.parse(await body(req,16384)))});
        return send(res,405,{error:'Use GET or POST'});
      }
      // Telegram, connected from the page after the account is made (telegram-connect.mjs).
      if(route==='/api/telegram'||route.startsWith('/api/telegram/')){
        if(!auth.authorized(req))return send(res,403,{error:'Sign in as the server owner to connect Telegram.'});
        if(route==='/api/telegram'&&req.method==='GET')return send(res,200,telegramConnection.status());
        if(route==='/api/telegram/connect'&&req.method==='POST'){const input=JSON.parse(await body(req,4096));return send(res,200,await telegramConnection.connect(input.token,{timezone:input.timezone,address:input.address}));}
        if(route==='/api/telegram/pair'&&req.method==='POST'){const input=JSON.parse(await body(req,4096)||'{}');return send(res,200,await telegramConnection.pair({timezone:input.timezone,address:input.address}));}
        if(route==='/api/telegram/pair'&&req.method==='GET')return send(res,200,await telegramConnection.pairStatus());
        if(route==='/api/telegram/disconnect'&&req.method==='POST')return send(res,200,telegramConnection.disconnect());
        return send(res,404,{error:'Unknown operation'});
      }
      // The morning brief as sent, kept on this computer only (core/brief-sent.mjs): today's, or the day asked for, and the days kept.
      // Its text goes to the signed-in owner and nowhere else; the evidence and the drafts behind it never leave the file.
      if(route==='/api/brief/sent'||route==='/api/brief/sent/days'){
        if(!auth.authorized(req))return send(res,403,{error:'Sign in as the server owner to read your brief.'});
        if(req.method!=='GET')return send(res,405,{error:'Use GET'});
        const today=briefToday(store);
        if(route==='/api/brief/sent/days')return send(res,200,{today,days:sentBriefDays(store.root,{days:SENT_BRIEF_DAYS,today})});
        const day=url.searchParams.get('day')||today;
        if(!isBriefDay(day))return send(res,400,{error:'A day is written like 2026-12-10'});
        const brief=sentBrief(store.root,day);
        if(!brief)return send(res,200,{day,brief:null});
        // A brief that could not be written is its one sentence (failed); one Telegram did not take carries the line that says so (ticket 17).
        const notice=brief.failed?null:briefNotice(brief);
        return send(res,200,{day:brief.day,created_at:brief.created_at,text:brief.text,delivery:brief.delivery,...(brief.failed?{failed:true}:{}),...(notice?{notice}:{})});
      }
      // The dashboard's "Tell Godspeed about you" card (core/context-setup.mjs): shown until the
      // getting-to-know-you chat ended; "Hide" ends it as skipped.
      if(route==='/api/context-setup'){
        if(req.method==='GET')return send(res,200,{show:showContextCard(store),state:readContext(store)?.state||null});
        if(req.method==='POST'){const input=JSON.parse(await body(req,1024));if(input.action!=='skip')return send(res,400,{error:'Use skip'});markContext(store,'skip');return send(res,200,{show:false,state:readContext(store)?.state});}
        return send(res,405,{error:'Use GET or POST'});
      }
      if(menerioImport.mutating&&(route==='/mcp'||route.startsWith('/api/'))&&!['/api/session','/api/status','/api/chat/options'].includes(route))return send(res,423,{error:'Your Menerio content is being copied. Wait for the import to finish.'});
      if(req.method==='POST'&&route.startsWith('/api/')&&!['/api/chat/stop','/api/backup','/api/functions/draft-event'].includes(route))await store.waitForWriter();
      if(route==='/chat'&&req.method==='GET'){
        res.writeHead(303,{'Location':'/dashboard/chat'+url.search,'Cache-Control':'no-store'});return res.end();
      }
      if(route==='/api/browser-chat'){
        const input=req.method==='POST'?JSON.parse(await body(req)):{},talkId=input.talk_id||url.searchParams.get('talk'),talk=talkId?query.rows('coach_talks').find(t=>t.id===talkId):null;if(talkId&&!talk)throw Error('Coaching conversation missing');
        const conversation=talk?'browser-owner-'+talk.id:'browser-owner';
        if(req.method==='GET')return send(res,200,{talk,messages:query.rows('conversation_messages').filter(m=>m.conversation_id===conversation).sort((a,b)=>a.created_at.localeCompare(b.created_at))});
        if(req.method==='POST'){
          if(typeof input.message!=='string'||!input.message.trim()||input.message.length>20000)throw new Error('Write a message of at most 20000 characters');
          const receiptId=input.request_id?'browser-request-'+hash([conversation,input.request_id]):null,requestHash=hash({conversation,input}),previous=receiptId?store.get('command_receipts',receiptId):null;
          if(receiptId&&chatRequests.has(receiptId))throw Error('This chat request is already running');
          if(previous){if(previous.request_hash!==requestHash)throw Error('Chat retry differs from the retained request');if(previous.state==='verified')return send(res,200,previous.result);throw Error('This interrupted chat request needs review before replay');}
          const controller=new AbortController();if(receiptId)chatRequests.set(receiptId,controller);
          try{
            if(receiptId)await store.saveAsync('command_receipts',{id:receiptId,state:'attempted',request_hash:requestHash},undefined,{signal:controller.signal});
            const sourceId=input.request_id?'browser-message-'+hash([conversation,input.request_id]):undefined;if(!sourceId||!store.get('conversation_messages',sourceId))await store.saveAsync('conversation_messages',{id:sourceId,role:'user',content:input.message,conversation_id:conversation,source_app:'browser-chat'},undefined,{signal:controller.signal});
            const result=await domains.invoke('conversation-chat',{message:input.message,conversation_id:conversation,request_id:input.request_id,talk_id:talk?.id,signal:controller.signal}),saved={reply:result.reply};
            if(receiptId)await store.saveAsync('command_receipts',{id:receiptId,state:'verified',result:saved},undefined,{signal:controller.signal});return send(res,200,saved);
          }catch(raw){const error=stoppedReply(controller,raw);if(receiptId&&store.get('command_receipts',receiptId)?.state==='attempted')await store.saveAsync('command_receipts',{id:receiptId,state:'needs_review',error:error.message});throw error;}finally{if(receiptId)chatRequests.delete(receiptId);}
        }
        return send(res,405,{error:'Use GET or POST'});
      }
      if(route==='/api/login-link'&&req.method==='POST'){if(!auth.configured())return send(res,200,auth.invite());const code=randomBytes(32).toString('hex');loginLinks.set(code,Date.now()+300000);return send(res,200,{path:'/login/'+code,expires_minutes:5});}
      if(route==='/api/assistant/open'&&req.method==='POST'){
        if(remote||process.platform!=='win32')throw new Error('Open the assistant on your Windows computer');
        const descriptor=JSON.parse(fs.readFileSync(assistantPath,'utf8').replace(/^\uFEFF/,''));if(!descriptor.verified||path.basename(descriptor.desktop)!=='Hermes.exe'||!fs.existsSync(descriptor.desktop))throw new Error('The Hermes desktop app is not on this computer');
        const child=spawn(descriptor.desktop,[],{cwd:store.root,detached:true,stdio:'ignore',windowsHide:false,env:{...assistantEnvironment({home:descriptor.home,workspace:store.root}),HERMES_DESKTOP_USER_DATA_DIR:path.join(path.dirname(assistantPath),'hermes-desktop-data'),HERMES_DESKTOP_APP_NAME:'Godspeed Mission Control Assistant',HERMES_DESKTOP_HERMES_ROOT:descriptor.sourceRoot,HERMES_DESKTOP_CWD:store.root,PLAYWRIGHT_BROWSERS_PATH:path.join(path.dirname(assistantPath),'hermes-runtime','browser-cache')}});child.unref();return send(res,200,{opened:true});
      }
      if(route==='/mcp'){
        const accessKey=apiKeys.authenticate(String(req.headers.authorization||'').replace(/^Bearer /,''));
        if(!auth.authorized(req)&&!accessKey)return send(res,401,{error:'Authentication required'});
        if(req.method!=='POST'){res.writeHead(405,{'Allow':'POST'});return res.end();}
        const input=JSON.parse(await body(req));if(accessKey&&input.method==='tools/call'&&!accessKey.scopes.includes(toolScope(input.params.name,input.params.arguments||{})))return send(res,403,{error:'This API key does not grant that capability'});
        const explain=error=>{const shown=userFacing(plainAIError(error),[store.root,store.state,mediaRoot,uiRoot,os.homedir(),os.tmpdir()]);if(!shown||error instanceof SyntaxError)console.error('Godspeed Mission Control: MCP '+String(input.params?.name||input.method)+' failed:',error);return shown||'Something went wrong on the server. The details are in its log.';};
        const response=await mcp(input,{store,query,index,domains,scopes:accessKey?.scopes,delegated:!!accessKey&&!apiKeys.installationAssistant(accessKey),explain});if(response===null){res.writeHead(202);return res.end();}return send(res,200,response);
      }
      if(route==='/api/pair/keys'&&req.method==='GET')return send(res,200,{data:pairKeys.map(({id,created_at,revoked_at})=>({id,created_at,revoked_at:revoked_at||null}))});
      if(route==='/api/pair/revoke'&&req.method==='POST'){const input=JSON.parse(await body(req)),key=pairKeys.find(k=>k.id===input.id);if(!key)throw new Error('Choose a paired device to disconnect');key.revoked_at||=new Date().toISOString();savePairKeys();return send(res,200,{revoked:true});}
      if(route==='/api/pair/create'&&req.method==='POST'){if(device!=='vps')throw new Error('Create a pairing code on your server');const code=randomBytes(16).toString('hex');pairCodes.set(code,Date.now()+300000);return send(res,200,{code,expires_minutes:5});}
      if(route==='/api/pair/connect'&&req.method==='POST'){const input=JSON.parse(await body(req));const result=await mediaSync.pair(input.origin,input.code);return send(res,200,{...result,media:await mediaSync.reconcile()});}
      if(route==='/api/media/sync'&&req.method==='POST')return send(res,200,await mediaSync.reconcile());
      if(route==='/api/media/offline'&&req.method==='POST'){const input=JSON.parse(await body(req));if(!['all','selected'].includes(input.offline))throw new Error('Choose all or selected media');const config=mediaSync.config();if(!config)throw new Error('Pair this device first');atomic(mediaSync.configPath,JSON.stringify({...config,offline:input.offline,selected:input.selected||[]}));return send(res,200,{ok:true});}
      if(route==='/api/media/manifest')return send(res,200,{data:mediaSync.manifest()});
      if(route==='/api/media/tombstone'&&req.method==='POST'){const input=JSON.parse(await body(req)),old=mediaSync.manifest().find(m=>m.path===input.path);if(!old||old.sha256!==input.sha256||!input.removed_at||!Number.isFinite(Date.parse(input.removed_at)))throw new Error('This removal does not match the saved media version');atomic(path.join(mediaRoot,hash(old.path)+'.mapping.json'),JSON.stringify({...old,removed_at:input.removed_at}));return send(res,200,{ok:true});}
      if(route.startsWith('/api/media/blob/')&&req.method==='GET'){const filename=mediaFileName(decodeURIComponent(route.slice('/api/media/blob/'.length)));if(!mediaSync.manifest().some(m=>m.file===filename&&!m.removed_at))return send(res,404,{error:'Unknown media object'});return sendFile(res,req,path.join(mediaRoot,filename),{'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff'});}
      if(route==='/api/media/transfer'&&req.method==='POST'){
        const input=JSON.parse(await body(req,140*1024*1024)),mapping=input.mapping,data=Buffer.from(input.data,'base64');
        if(hash(data)!==mapping.sha256||data.length!==mapping.size)throw new Error('Transfer integrity mismatch');
        mediaFileName(mapping.file);if(!mapping.file.startsWith(mapping.sha256+'-'))throw new Error('Invalid media object name');
        const old=mediaSync.manifest().find(m=>m.path===mapping.path);if(old&&old.sha256!==mapping.sha256)throw new Error('A different media version exists. Resolve it before transfer');
        atomic(path.join(mediaRoot,mapping.file),data);atomic(path.join(mediaRoot,hash(mapping.path)+'.mapping.json'),JSON.stringify(mapping));return send(res,200,{ok:true});
      }
      if (route === '/api/session') return send(res, 200, { user: { id: 'owner' }, profile: query.rows('profiles')[0] || { id: 'owner', display_name: auth.read().owner?.username || 'Owner' }, expires_at:auth.session(req)?.expires || null });
      // Settings, About: the version and release, this installation's folders, the food table's licence (core/about.mjs).
      if(route==='/api/about'&&req.method==='GET')return send(res,200,await about({store,mediaRoot,device}));
      // Settings, About: the newest release, the Update now button, which runs godspeed-update (core/update.mjs),
      // and the choice to update automatically (core/automatic-update.mjs).
      if(route==='/api/update'){
        if(req.method==='GET')return send(res,200,{...await updateOverview({root:store.root,refresh:url.searchParams.get('refresh')==='1'}),automatic:automaticUpdate.overview()});
        if(req.method!=='POST')return send(res,405,{error:'Use GET or POST'});
        const {code,...answer}=await startUpdate({root:store.root});return send(res,code,answer);
      }
      if(route==='/api/update/automatic'){
        if(req.method!=='POST')return send(res,405,{error:'Use POST'});
        return send(res,200,automaticUpdate.save(JSON.parse(await body(req,4096))));
      }
      if (route === '/api/status') return query.withSnapshot(()=>{const installation=query.rows('settings').find(row=>row.id==='installation'),aiAvailability=chatAIAvailability();return send(res, 200, { configured:!!installation,goalSetupComplete:query.rows('goals').some(g=>['active','adopted','paused','achieved','completed'].includes(g.status)),goals:query.rows('goals'),work:query.rows('work_items'),decisions:query.rows('decisions'),owner:installation?.owner,device,server:mediaSync.server()||(device==='vps'?device:null),platform:process.platform,aiConfigured:!!domains.provider,runtimeConfigured:aiAvailability==='ready'&&!assistantMissing,aiAvailability,assistantProblem:domains.provider&&!assistantMissing?null:assistantProblem,sync:sync.last,mediaSync:mediaSync.last,kinds:originalRuntime?enableKinds(store.root):kinds,problems: store.problems, lastScan: store.lastScan, lastIndex: index.lastRebuild, records: store.records.size, schedules: query.rows('jobs'),routineSwitches: originalRuntime&&!assistantMissing?routineSwitches(store,{jobs:hermesJobs(scheduler.home),home:scheduler.home}):null,assistantUpdate:originalRuntime?updateStatus(store):null, conflicts: sync.pendingConflicts().map(name=>{try{const c=JSON.parse(fs.readFileSync(path.join(store.root,'conflicts',name),'utf8'));return {id:c.id,kind:c.kind,path:c.path||c.type+'/'+c.record_id};}catch{return {id:name.replace(/\.json$/,''),kind:null,path:null,degraded:true};}}) });});
      if(route==='/api/hermes-update'){
        if(!domains.hermesUpdate)return send(res,200,{available:false});
        if(req.method==='GET')return send(res,200,{available:true,...updateStatus(store)});
        if(req.method!=='POST')return send(res,405,{error:'Use GET or POST'});
        const input=JSON.parse(await body(req,4096));if(typeof input.enabled!=='boolean')throw Error('Choose whether to keep the assistant program up to date');
        domains.hermesUpdate.setEnabled(input.enabled);return send(res,200,{available:true,...updateStatus(store)});
      }
      // The watched domains Settings lists (domain-watch.mjs); a removed one is not shown.
      if(route==='/api/domain-watches')return query.withSnapshot(()=>send(res,200,{domains:query.rows('domain_watches').filter(w=>!w.removed_at)}));
      if(route==='/api/personal')return query.withSnapshot(()=>send(res,200,{goals:query.rows('goals'),work:query.rows('work_items'),deadlines:query.rows('deadlines'),talks:query.rows('coach_talks'),habits:query.rows('habits'),journal:query.rows('journal'),health:latestPerDayMetric(query.rows('health_observations')),forecasts:query.rows('forecasts'),watch:query.rows('watch_topics'),jobs:query.rows('jobs')}));
      // The AI the person connects in Settings serves the notebook and, unless they untick it,
      // the routines and the chat too: it is written into Hermes' own home (core/routine-ai.mjs),
      // and one short request through Hermes shows whether the routines can reach it.
      if(route==='/api/provider'&&req.method==='GET'){
        const saved=readSavedProvider(providerPath);return send(res,200,saved?providerView(saved):{configured:false,key:false});
      }
      if(route==='/api/provider'&&req.method==='POST'){
        // Reconnecting reads over a damaged saved file as if none were saved (#861 review D4): the
        // new connection is tested and written whole, so the log line's instruction works. The
        // damaged file's one plain log line per request is kept by readSavedProvider.
        let saved=null;try{saved=readSavedProvider(providerPath);}catch{saved=null;}
        const input=JSON.parse(await body(req)),address=String(input.url||'').trim(),submittedKey=typeof input.key==='string'?input.key.trim():input.key;
        const normalizedAddress=!address||/\/chat\/completions\/?$/.test(address)?address:baseAddress(address)+'/chat/completions';
        const retainedKey=!submittedKey&&saved&&baseAddress(normalizedAddress)===baseAddress(saved.url)?saved.key:submittedKey;
        const config={url:normalizedAddress,key:retainedKey,model:typeof input.model==='string'?input.model.trim():input.model};
        const chosen=modelProvider(config);if(!chosen)throw new Error('Provide a model endpoint, key and model name');
        const routines=routineAI&&input.routines!==false;
        if(routines)hermesSettingsFor(config);
        // The main AI is not the backup's service either (SAME_SERVICE): the backup would be no backup.
        try{const want=hermesSettingsFor(config),saved=readBackupEndpoint(store.state);
          const backups=[saved&&backupEntryFor(saved),routineAI&&fallbackChain(fs.readFileSync(path.join(routineAI.home,'config.yaml'),'utf8'))[0]];
          if(backups.some(b=>sameService(want,b)))throw Object.assign(new Error(BACKUP_SERVICE),{backupService:true});}
        catch(error){if(error.backupService)throw error;}
        // Settings' own sentence for whatever the answer says, chosen here (ai-outcome.mjs), so the
        // provider's raw words no longer travel to the browser for it to be worded (#861).
        try{await chosen({kind:'connection-test',contract:'Reply with Connected.',timeout_ms:CONNECTION_TEST_BUDGET.ms});}catch(error){throw connectionTestError(error);}
        const kept=guarded(chosen);
        // BOTH OR NEITHER: the assistant's profile and the notebook's own file are written together
        // before anything switches, and a failure in either leaves both as they were.
        const save=()=>{atomic(providerPath,JSON.stringify(config));fs.chmodSync(providerPath,0o600);};
        if(routines){
          try{connectRoutineAI({...routineAI,config,commit:save});}
          catch(error){console.error('Godspeed Mission Control: the new AI could not be saved:',error);throw Object.assign(new Error('Your AI answered, but it could not be saved for the assistant and the notebook together. Nothing was changed: both keep the AI they had. Try again, and if it keeps failing, look at the notebook\'s log.'));}
        }else save();
        // The test just above answered, so the new AI starts ready, and the next reader checks it again in five seconds (#590, #764).
        provider=trackAIHealth(kept,{initial:'ready'});domains.provider=provider;scheduler.executor=jobExecutor(provider,query);lastChatCheckAt=Date.now();savedConfig=config;
        ensureSpendGuard();
        if(!routines)return send(res,200,{connected:true,provider:providerView(config),routines:routineAI?{available:true,...routineAIStatus(routineAI)}:{available:false}});
        return send(res,200,{connected:true,provider:providerView(config),routines:{available:true,...await checkRoutineAI({...routineAI,executable:descriptor.executable,cwd:store.root,sourceRoot:descriptor.sourceRoot})}});
      }
      // Removing the AI connected above (#779): what it wrote into Hermes for the routines and the chat
      // goes first, so a failure there leaves the connection whole and Remove can be tried again; then
      // its saved file, even one that no longer reads as a connection. The running notebook then uses
      // the GODSPEED_MODEL_* address, or a Hermes that keeps an AI of its own, or none. Startup is
      // looser: after a restart a verified Hermes is picked even when it keeps no AI.
      if(route==='/api/provider/remove'&&req.method==='POST'){
        let saved=null;try{saved=JSON.parse(fs.readFileSync(providerPath,'utf8'));}catch{}
        if(routineAI&&saved)disconnectRoutineAI({...routineAI,config:saved});
        let removed=true;try{fs.unlinkSync(providerPath);}catch(error){if(error.code!=='ENOENT')throw error;removed=false;}
        const next=guarded(modelProvider({url:process.env.GODSPEED_MODEL_URL,key:process.env.GODSPEED_MODEL_KEY,model:process.env.GODSPEED_MODEL}))
          ||(routineAI&&routineAIStatus(routineAI).source!=='none'?hermesProvider({executable:descriptor.executable,home:descriptor.home,cwd:store.root,sourceRoot:descriptor.sourceRoot}):null);
        provider=next?trackAIHealth(next):null;domains.provider=provider;scheduler.executor=jobExecutor(provider,query);lastChatCheckAt=0;savedConfig=null;
        return send(res,200,{removed,connected:!!provider,provider:{configured:false,key:false},routines:routineAI?{available:true,...routineAIStatus(routineAI)}:{available:false}});
      }
      if(route==='/api/spend-guard'&&req.method==='GET')return send(res,200,spendGuardStatus(store,{hermesHome:routineAI?.home}));
      if(route==='/api/spend-guard'&&req.method==='POST'){
        const input=JSON.parse(await body(req,4096));saveSpendGuardSettings(store,input);return send(res,200,spendGuardStatus(store,{hermesHome:routineAI?.home}));
      }
      // The Goals page: each goal's weekly number and readings, bets and verdicts, today's decision, the
      // work and its checks, what went out, the research brief, and the routines' AI (core/goal-overview.mjs).
      if(route==='/api/goals/overview'&&req.method==='GET')return send(res,200,{...goalOverview({store,query}),ai:routineAI?{available:true,...routineAIStatus(routineAI)}:{available:false}});
      if(route==='/api/routine-ai'&&req.method==='GET')return send(res,200,routineAI?{available:true,...routineAIStatus(routineAI)}:{available:false});
      // A BACKUP AI the person connects in Settings (core/backup-ai.mjs, discussion #20): never added
      // by Godspeed itself. Tested like the main one before anything is saved, then kept in Hermes'
      // fallback chain (when the routines run through Hermes) and as the notebook's second address.
      const backupHome=routineAI?.home||null;
      if(route==='/api/backup-ai'&&req.method==='GET')return send(res,200,{hermes:!!backupHome,...backupStatus({home:backupHome,state:store.state})});
      if(route==='/api/backup-ai'&&req.method==='POST'){
        // Once the backup is saved, an OpenRouter backup key starts the hourly spending check (#704).
        res.once('finish',()=>{try{ensureSpendGuard();}catch{}});
        const input=JSON.parse(await body(req)),address=String(input.url||'').trim(),config={url:!address||/\/chat\/completions\/?$/.test(address)?address:baseAddress(address)+'/chat/completions',key:typeof input.key==='string'?input.key.trim():input.key,model:typeof input.model==='string'?input.model.trim():input.model};
        const candidate=modelProvider(config);if(!candidate)throw new Error('Provide a model endpoint, key and model name');
        const entry=backupEntryFor(config);
        // A backup is another service than the main AI (the one Hermes runs, and the notebook's own
        // address), as in /backupai: when one service fails, its other models and keys usually fail
        // with it, and Hermes counts the same service behind itself as no backup.
        let main=null;try{main=backupEntryFor(JSON.parse(fs.readFileSync(providerPath,'utf8')));}catch{}
        const hermesMain=backupHome?routineAIStatus(routineAI):null;
        if(sameService(entry,main)||sameService(entry,hermesMain))throw new Error(SAME_SERVICE);
        try{await candidate({kind:'connection-test',contract:'Reply with Connected.',timeout_ms:CONNECTION_TEST_BUDGET.ms});}catch(error){throw connectionTestError(error);}
        return send(res,200,{connected:true,hermes:!!backupHome,...connectBackupAI({home:backupHome,state:store.state,config})});
      }
      // The ChatGPT plan sign-in (planSignIn above): its state, start it for the main AI or the
      // backup, cancel it. The plan cannot be both: Hermes counts a plan behind itself as no backup.
      if(route==='/api/ai-signin'&&req.method==='GET')return send(res,200,planSignIn?{available:true,...planSignIn.view()}:{available:false,state:'idle'});
      if(route==='/api/ai-signin/start'&&req.method==='POST'){
        if(!planSignIn)throw new Error('A ChatGPT plan is signed in where Hermes runs your routines; this notebook has none.');
        const as=JSON.parse(await body(req)).as;
        if(as==='backup'&&routineAIStatus(routineAI).provider===PLAN_PROVIDER)throw new Error(SAME_SERVICE);
        if(as==='main'&&fallbackChain(fs.existsSync(path.join(backupHome,'config.yaml'))?fs.readFileSync(path.join(backupHome,'config.yaml'),'utf8'):'')[0]?.provider===PLAN_PROVIDER)throw new Error(BACKUP_SERVICE);
        return send(res,200,{available:true,...await planSignIn.start(as)});
      }
      if(route==='/api/ai-signin/cancel'&&req.method==='POST')return send(res,200,planSignIn?{available:true,...planSignIn.cancel()}:{available:false,state:'idle'});
      if(route==='/api/backup-ai/remove'&&req.method==='POST')return send(res,200,{hermes:!!backupHome,...removeBackupAI({home:backupHome,state:store.state})});
      // VOICE REPLIES (core/voice-replies.mjs, discussion #41): the voice the assistant answers voice
      // notes with, kept in Hermes' own home. An ElevenLabs voice is kept only after a sample worked.
      if(route==='/api/'+PHONE_HEALTH_STATUS||route==='/api/'+PHONE_HEALTH_RENEW){
        // The address carries the phone's credential, so Settings shows or renews it only through the signed-in web door, never on a door that is open or plain http.
        if(!phoneUploads||!onWebDoor){if(route==='/api/'+PHONE_HEALTH_STATUS)return send(res,200,phoneHealthAnswer({available:false}));return send(res,404,{error:'Unknown operation'});}
        if(route==='/api/'+PHONE_HEALTH_RENEW&&req.method!=='POST')return send(res,405,{error:'Use POST'});
        const link=notebookAddress({port:server.address().port}).link;
        // The token travels only inside an https address: over http a network observer would read the phone's credential.
        if(!link?.startsWith('https://')){if(route==='/api/'+PHONE_HEALTH_RENEW)return send(res,409,{error:'A new address needs this server\'s https web address'});return send(res,200,phoneHealthAnswer({available:true,address:null}));}
        const token=route==='/api/'+PHONE_HEALTH_RENEW?renewToken(store.state):ensureToken(store.state);
        if(!token)return send(res,200,phoneHealthAnswer({available:true,address:null,damaged:true}));
        return send(res,200,phoneHealthAnswer({available:true,address:link.replace(/\/dashboard$/,'')+'/ingest/'+token}));
      }
      if(route==='/api/voice'&&req.method==='GET')return send(res,200,backupHome?voiceStatus({home:backupHome,state:store.state}):{available:false});
      if(route==='/api/voice'&&req.method==='POST'){
        if(!backupHome)throw new Error('Voice replies are made where Hermes runs your assistant; this notebook has none.');
        return send(res,200,await saveVoice({home:backupHome,state:store.state,input:JSON.parse(await body(req,16384))}));
      }
      // STICKERS (core/sticker-settings.mjs, 2.0.0-beta.45.3): which sticker set the assistant sends in Telegram, or none; shown only where Telegram is connected.
      if(route==='/api/stickers'&&(req.method==='GET'||req.method==='POST')){
        if(!backupHome)return send(res,200,{available:false});
        let connected=telegramInHermes(backupHome);if(!connected)try{connected=!!telegramConnection.status().connected;}catch{}
        if(req.method==='GET')return send(res,200,stickerStatus({home:backupHome,state:store.state,telegram:connected}));
        return send(res,200,saveStickers({home:backupHome,state:store.state,choice:JSON.parse(await body(req,1024)).choice,telegram:connected}));
      }
      if(route==='/api/routine-ai/check'&&req.method==='POST'){if(!routineAI)throw new Error('This notebook runs no routines through Hermes');return send(res,200,{available:true,...await checkRoutineAI({...routineAI,executable:descriptor.executable,cwd:store.root,sourceRoot:descriptor.sourceRoot})});}
      if(route==='/api/sync/configure'&&req.method==='POST'){
        // A computer not yet signed in to GitHub signs in once, then the same check runs again (github-sign-in.mjs).
        const input=JSON.parse(await body(req));return send(res,200,await connectRecordSync({url:input.url,configure:url=>syncRunner.configure(url),signIn:githubSignIn}));
      }
      // Settings > Add-ons: the shipped list, and the one way to add one (core/addons-install.mjs). A sign-in it starts is followed at /api/sync/sign-in.
      if(route==='/api/addons'&&req.method==='GET'){const links=pages.list();return send(res,200,{addons:await Promise.all(addons.list(links).map(async a=>({...a,...(links[a.id]?{page:links[a.id]}:{}),...(a.installed?await addonNotebook.summary(a.id):{})})))});}
      // An add-on's pages in the notebook (core/addon-notebook.mjs): the page with its fields' current values, a field write, an action and a job. Each names an installed add-on and a part its own `pages` answered.
      if(route==='/api/addons/events'&&req.method==='GET')return streamAddons(res,()=>authorized(req,route));
      const filesMatch=fileRoute.exec(route);
      if(filesMatch){
        const [,addonId,pageId,partId,,fileId,kind]=filesMatch;
        const missing=()=>send(res,404,{error:'That file or upload is no longer listed.'});
        if(req.method==='POST'&&kind){
          const {form,file}=await multipartFile(req,`This file is too large. Max is ${MEDIA_UPLOAD_MAX_MB} MB.`);
          const page=await addonNotebook.page(addonId,pageId,{strict:true});
          const part=page?.parts.find(p=>(p.kind==='files'||p.kind==='app-board')&&p.id===partId);
          const upload=part?.uploads.find(u=>u.kind===kind);
          if(!upload)return missing();
          if(res.destroyed)return;
          // Only the app board says which app an upload is for; a files part's upload carries the file alone.
          const input=part.kind==='app-board'?addonUploadInput(form):{};
          return send(res,200,await handOffUpload(addonNotebook,addonId,upload,file,input));
        }
        if(req.method==='GET'&&!kind){
          const signedIn=()=>auth.authorized(req);
          if(!signedIn())return send(res,401,{error:'Sign in to view or download add-on files.',code:auth.cookie(req)?'SESSION_EXPIRED':'SIGN_IN_REQUIRED'});
          const select=page=>{
            const part=page?.parts.find(p=>(p.kind==='files'||p.kind==='app-board')&&p.id===partId);
            return fileId?part?.files.find(f=>f.id===fileId):part?.downloadAll;
          };
          const file=select(await addonNotebook.page(addonId,pageId,{strict:true}));
          const handle=file&&await openListedFile(file.path);
          if(!handle)return missing();
          return await sendFile(res,req,handle,fileHeaders(file,!fileId||url.searchParams.get(downloadParam)==='1'),
            missing,()=>{
              const latest=select(addonNotebook.latestPage(addonId,pageId));
              return signedIn()&&latest?.path===file.path&&latest.title===file.title&&latest.mediaType===file.mediaType;
            });
        }
      }
      const answerMatch=answerRoute.exec(route),stopMatch=stopRoute.exec(route);
      const jobMutation=answerMatch??stopMatch;
      if(jobMutation&&req.method==='POST'){
        const input=JSON.parse(await body(req,65536));
        const request=answerMatch?{kind:'answer',phase:input.phase,answer:input.answer}:{kind:'stop',phase:input.phase};
        if(answerMatch&&Object.keys(input).some(key=>!['page',...JOB_SCOPE_FIELDS,'phase','answer'].includes(key))){
          return send(res,400,{error:'Send only the job scope, phase and answer.'});
        }
        return await scopedJob(res,jobMutation[1],input.page,jobScope(input),jobMutation[2],request,()=>send(res,404,{error:'That job is no longer listed.'}));
      }
      const addonMatch=addonRoute.exec(route);
      if(addonMatch){
        const [,addonId,what,rest]=addonMatch,missing=()=>send(res,404,{error:'That page is not there.'});
        const bindingOf=({note,section})=>hash([note,section]);
        if(what==='pages'&&req.method==='GET'&&rest){
          const saved=continuations.records(addonId,rest);
          const page=await addonNotebook.page(addonId,rest,{detail:true});
          await continuations.retireScopes(saved,page?.pageRemoved?null:page,continuations.revision(addonId));
          if(!page)return missing();
          if(page.pageRemoved)return send(res,404,{error:'That page is not there.',pageRemoved:true});
          const field=(read,bind)=>{try{return read(store,bind); }catch(error){if(error.status)return '';throw error;}};
          const visible=addonFieldAccess(query,page);
          const parts=page.parts.map(p=>{
            if(p.kind==='files')return publicFiles(p,fileBase(route,p.id));
            if(p.kind==='app-board')return {...p,...publicPartFiles(p,fileBase(route,p.id))};
            if(p.bind){
              const aiVisible=visible.has(p.id);
              const bound={...p,binding:bindingOf(p.bind),aiVisible,aiEligible:aiVisible&&!p.aiHookInvalid};
              if(p.kind==='text')return {...bound,value:field(readField,p.bind)};
              const base=field(readListField,p.bind);
              return {...bound,base,items:listItems(base)};
            }
            if(p.kind==='people')return {...p,people:projectPeople(query,p)};
            if(p.kind==='note'){let id='';try{id=noteOf(store,p.note).id;}catch{}return {...p,note:undefined,noteId:id};}
            return p;
          }).map(({bind,...p})=>p);
          // A page with buttons can start a scoped job before it lists an attempt.
          // File declarations already advertise the scoped protocol.
          const jobs=page.jobs??(parts.some(p=>p.kind==='action'||p.kind==='choice'||p.kind==='steps'&&p.steps.some(step=>step.action))&&!parts.some(p=>p.kind==='files')?[]:undefined);
          return send(res,200,{id:page.id,title:page.title,intro:page.intro,parts,
            ...(typeof page.walk==='boolean'?{walk:page.walk}:{}),
            ...(page.chat?{chat:page.chat}:{}),...(jobs?{jobs}:{})});
        }
        if(what==='field-proposal'&&req.method==='POST'&&!rest){
          const input=JSON.parse(await body(req,262144)),session=addonSession(req);
          if(!isProposalRequest(input))return send(res,400,{error:'Send a valid draft to prepare or save.'});
          const result=input.operation==='prepare'
            ?await domains.addonChat.prepare(addonId,input,session)
            :await domains.addonChat.accept(addonId,input,session);
          return send(res,200,result);
        }
        if(what==='field'&&req.method==='POST'&&!rest){
          const input=JSON.parse(await body(req,262144)),page=await addonNotebook.page(addonId,String(input.page)),part=page?.parts.find(p=>p.id===input.part&&p.bind);
          if(!part)return missing();
          if((Object.hasOwn(input,'note')&&input.note!==part.bind.note)||
             (Object.hasOwn(input,'bind')&&input.bind?.note!==part.bind.note)){
            return send(res,400,{error:'That field belongs to a different note.'});
          }
          if(typeof input.binding!=='string'){
            return send(res,400,{error:'This field has no original note and section.'});
          }
          if(input.binding!==bindingOf(part.bind)){
            return send(res,409,{state:'binding-changed',error:'The add-on changed where this field is saved. Your draft is still here.'});
          }
          const list=part.kind==='list';
          const result=await writeField(store,part.bind,{value:input.value,base:input.base,list,indices:input.indices});
          const shape=text=>list?listItems(text):text;
          if(result.state==='conflict')return send(res,409,{state:'conflict',current:shape(result.current),...(list?{base:result.current}:{}),error:'This changed while you were typing. Both versions are kept.'});
          return send(res,200,{state:'saved',value:shape(result.value),...(list?{base:result.value}:{}),...await addonNotebook.changed(addonId,part.id)});
        }
        if(what==='action'&&req.method==='POST'&&!rest){
          const input=JSON.parse(await body(req,65536)), scope=jobScope(input);
          if(!validJobScope(scope))return missing();
          const page=await addonNotebook.page(addonId,input.page,{strict:scope.file!==undefined});
          const part=page?.parts.find(p=>p.id===scope.part);
          const action=scopedAction(page,scope,input.action),command=action?.action;
          const values=part?.kind==='files'
            ?{file:scope.file,...(typeof input.input?.answer==='string'?{answer:input.input.answer}:{})}
            :input.input;
          if(!command)return missing();
          if(action.confirm&&input.confirmed!==true)return send(res,400,{error:'Confirm this action first.'});
          if(input.action!==undefined&&input.action!==command)return send(res,409,{error:'The add-on changed this action. Reload the page and try again.'});
          if(part.kind==='choice'&&!part.choices.some(choice=>choice.id===values?.choice))return send(res,400,{error:'Pick one of the listed choices.'});
          if(action.continuable){
            if(input.previous!==null&&!validJobId(input.previous))return send(res,400,{error:'Reload this page before starting the job.'});
            return send(res,200,await continuations.start(addonId,page.id,scope,input,values));
          }
          const current=listedJob(page,scope);
          const key=jobScopeKey(addonId,page.id,scope), installed=addonNotebook.installed(addonId);
          if(!installed)return missing();
          const revision=addonNotebook.revision(installed);
          const remember=answer=>{
            if(answer?.state==='working'&&answer.job){
              const prior=acknowledgedJobs.get(key);
              if(prior?.job!==answer.job||prior.revision!==revision||prior.command!==command){
                acknowledgedJobs.set(key,{addonId,job:answer.job,state:'working',revision,command});
              }
            }
            return answer;
          };
          if(input.previous===undefined&&!part.jobBacked&&!current)return send(res,200,remember(await addonNotebook.action(addonId,command,values)));
          if(input.previous!==null&&!validJobId(input.previous))return send(res,400,{error:'Reload this page before starting the job.'});
          // Listed jobs have one slot. For buttons that can answer immediately,
          // only a repeat of the same submission should wait for its acknowledgement.
          const submission=part.jobBacked||current
            ?null
            :[input.previous,Object.entries({...values}).sort(([a],[b])=>a<b?-1:a>b?1:0)];
          const startKey=JSON.stringify([key,revision,command,submission]);
          for(let pending=startingJobs.get(startKey);pending;pending=startingJobs.get(startKey)){
            const answer=await pending;
            if(answer?.state==='working')return send(res,200,answer);
            if(!answer)return send(res,409,{error:'Another request just ran this action. Try again.'});
          }
          const acknowledged=acknowledgedJobs.get(key);
          const acknowledgement=job=>({state:'working',job,message:''});
          if(current&&input.previous!==current)return send(res,200,remember(acknowledgement(current)));
          const unlisted=!current&&acknowledged?.revision===revision&&acknowledged.command===command?acknowledged:undefined;
          if(unlisted?.state==='working')return send(res,200,acknowledgement(unlisted.job));
          if(!current&&input.previous!==null&&input.previous!==unlisted?.job){
            return send(res,409,{error:'Reload this page before starting the job.'});
          }
          // A reload can send a second start before the add-on has returned a job ID.
          const starting=(async()=>{
            const answer=await addonNotebook.action(addonId,command,{
              ...values,notebookJob:{page:page.id,...scope,previous:current},
            },{managed:true});
            if(answer)return remember(answer);
            const recorded=listedJob(await addonNotebook.page(addonId,page.id,{strict:true}),scope);
            if(recorded&&(recorded!==current||(await addonNotebook.job(addonId,recorded,{managed:true}))?.state==='working')){
              return remember(acknowledgement(recorded));
            }
          })();
          startingJobs.set(startKey,starting);
          try{
            const answer=await starting;
            return answer
              ?send(res,200,answer)
              :send(res,503,{error:'The add-on could not confirm that the job started.'});
          }finally{
            startingJobs.delete(startKey);
          }
        }
        if(what==='job'&&req.method==='GET'&&rest){
          const scope=Object.fromEntries(url.searchParams);
          if(['page',...JOB_SCOPE_FIELDS].some(key=>url.searchParams.has(key)))return await scopedJob(res,addonId,scope.page,jobScope(scope),rest,undefined,missing);
          const answer=await addonNotebook.job(addonId,rest);
          return answer?send(res,200,answer):missing();
        }
      }
      if(route==='/api/addons/remove'&&req.method==='POST'){
        const input=JSON.parse(await body(req)),result=await addons.remove(input.addon,{data:input.data});
        if(result.state==='removed')await continuations.retireInstallations(result.id);
        return send(res,200,result);
      }
      if(route==='/api/addons/add'&&req.method==='POST'){
        const input=JSON.parse(await body(req)),result=await addons.add(input.addon,{confirmed:input.confirmed===true});
        if(result.id)await continuations.retireInstallations(result.id);
        // The page an add-on brings is known at once, not at the next scan, so the menu has it when the add-on is said to be added.
        pages.update();
        return send(res,200,result);
      }
      if(route==='/api/sync/sign-in'&&req.method==='GET')return send(res,200,{signIn:githubSignIn.status()});
      if(route==='/api/sync/run'&&req.method==='POST'){
        // A notebook that never connected sync is told so, instead of running git and showing its error.
        if(!fs.existsSync(path.join(store.state,'sync-config.json')))return send(res,200,{status:{...syncNotConnected}});
        return send(res,200,{status:await syncRunner.run()});
      }
      if(assistantMissing&&req.method==='POST'&&ASSISTANT_ROUTES.includes(route))throw Error(assistantProblem);
      // "server": the server this computer is paired with, whatever it is called, or this machine
      // when it is the server (the one that makes pairing codes). Until 9 October 2026 the button
      // sent the name 'vps', which only the one-click server has.
      if(route==='/api/owner'&&req.method==='POST'){const input=JSON.parse(await body(req));const owner=input.owner==='this'?device:input.owner==='server'?mediaSync.server()||(device==='vps'?device:null):input.owner;if(owner===null)throw new Error('Pair this computer with your server first, under Pair the server and media, then choose the server here');if(typeof owner!=='string'||!/^[a-z0-9][a-z0-9-]{0,39}$/.test(owner))throw new Error('Choose the machine that runs the routines by its name');await scheduler.transfer(owner);return send(res,200,{owner});}
      // Settings > Notifications: the morning brief and the weekly review, on or off and when (native-scheduler.mjs).
      if(route==='/api/notifications'){
        if(!originalRuntime||assistantMissing)return send(res,200,{available:false});
        if(req.method==='GET')return send(res,200,{available:true,...scheduler.notifications()});
        if(req.method==='POST')return send(res,200,{available:true,...await scheduler.setNotifications(JSON.parse(await body(req,4096)))});
        return send(res,405,{error:'Use GET or POST'});
      }
      // SETTINGS > MORNING BRIEF (2.0.0-beta.44, ticket 18; core/brief-settings.mjs), for the owner only. The
      // body is read here and never logged: a calendar's secret address travels in it, straight to
      // addCalendarLink. A body that is not JSON is refused without its text (JSON.parse quotes a piece of it).
      if(route==='/api/brief/settings'||route==='/api/brief/settings/linkedin'){
        if(!auth.authorized(req))return send(res,403,{error:'Sign in as the owner to change the morning brief.'});
        if(!originalRuntime||assistantMissing){if(req.method==='GET')return send(res,200,{available:false});return send(res,400,{error:assistantProblem||'The morning brief is set where Hermes runs your assistant; this notebook has none.'});}
        if(route==='/api/brief/settings/linkedin'){if(req.method!=='GET')return send(res,405,{error:'Use GET'});return send(res,200,await briefLinkedin());}
        if(req.method==='GET')return send(res,200,briefSettingsView({store,scheduler}));
        if(req.method!=='POST')return send(res,405,{error:'Use GET or POST'});
        let input;
        try{input=JSON.parse(await body(req,65536));}
        catch(error){if(error?.tooLarge)throw error;return send(res,400,{error:'The request was not valid JSON.'});}
        // A preview searches for minutes: a page that is closed stops it.
        const stop=new AbortController();res.once('close',()=>{if(!res.writableEnded)stop.abort();});
        const answer=await briefSettingsOperation(input,{store,scheduler,provider:domains.provider,signal:stop.signal});
        return send(res,answer.status,answer.body);
      }
      if(route==='/api/workouts'){
        if(!originalRuntime||!workouts)return send(res,200,{available:false,connected:false,rows:0,minute:null,last_run:null,problems:[],routine:null});
        const routine=()=>scheduler.workoutsRoutineStatus();
        if(req.method==='GET')return send(res,200,await workouts.status({routine:routine()}));
        if(req.method==='POST'){
          scheduler.requireOwner('Connect Workouts from Hevy');
          const input=JSON.parse(await body(req,256));
          if(typeof input.key!=='string'||input.key.length>128)throw Error('Enter a Hevy API key.');
          await workouts.connect(input.key);
          try{await scheduler.followWorkouts({reconnect:true});}
          catch{const status=await workouts.status({routine:routine()});const retained=status.routine?.state==='scheduled';return send(res,202,{...status,pending:true,message:retained?'The notebook routine is running, but Godspeed could not remove the standalone schedule. Godspeed will retry automatically.':'The notebook routine could not be set up yet. Godspeed will retry automatically; any existing standalone schedule stays in place.'});}
          return send(res,200,await workouts.status({routine:routine()}));
        }
        return send(res,405,{error:'Use GET or POST'});
      }
      if(route==='/api/workouts/disconnect'&&req.method==='POST'){
        if(!originalRuntime||!workouts)throw Error('Workouts from Hevy needs the assistant');
        await scheduler.disconnectWorkouts();
        const entry=readNotebookRoutines(store).jobs.find(job=>job.key==='workouts');
        return send(res,200,await workouts.status({routine:entry?{state:'disconnected'}:null}));
      }
      if(route==='/api/routines/switch'&&req.method==='POST'){const input=JSON.parse(await body(req,4096));if(!originalRuntime)throw new Error('Routines need the assistant');await setRoutineSwitch(store,input);if(scheduler.owns()){try{await scheduler.followNoticeSender();await scheduler.followSwitches();await Promise.all([scheduler.followJournal(),scheduler.followConnectionCheck(),scheduler.followMailCount(),scheduler.followWorkouts()]);}catch(error){throw new Error('Your switch is saved, but the assistant could not set the routine up yet ('+String(error?.message||error).slice(0,200)+'). It retries by itself, with longer waits after repeated failures.');}}return send(res,200,{data:routineSwitches(store,{jobs:hermesJobs(scheduler.home),home:scheduler.home})});}
      if(route==='/api/delivery'&&req.method==='POST'){const input=JSON.parse(await body(req));if(!['notebook','telegram'].includes(input.delivery)||input.delivery==='telegram'&&!originalRuntime&&!scheduler.deliver)throw new Error('Configure Telegram before choosing chat delivery');const settings=store.get('settings','installation');if(!settings)throw new Error('Start with a goal first');await store.saveAsync('settings',{id:settings.id,delivery:input.delivery,delivery_chosen_at:new Date().toISOString()});const moved=originalRuntime?await scheduler.followDelivery():[];return send(res,200,{delivery:input.delivery,moved:moved.length});}
      if(route==='/api/conflicts'&&req.method==='GET')return send(res,200,{data:sync.pendingConflicts().map(name=>{
        // One pending conflict whose record is gone (a stale-write whose record
        // was removed) or whose file no longer reads must not throw away the
        // whole list: it is shown degraded so the rest still load and it can
        // still be dismissed (SY13, 2026-10-07).
        const id=name.replace(/\.json$/,'');
        try{return conflictView(store,id,{assistantPath});}
        catch(error){let raw={};try{raw=JSON.parse(fs.readFileSync(path.join(store.root,'conflicts',name),'utf8'));}catch{}
          return {id:raw.id||id,kind:raw.kind,path:raw.path||(raw.type&&raw.record_id?raw.type+'/'+raw.record_id:null),degraded:true,detail:String(error.message)};}
      })});
      if(route==='/api/conflicts/resolve'&&req.method==='POST'){
        const input=JSON.parse(await body(req));resolveSavedConflict(store,input,{assistantPath});
        return send(res,200,{ok:true});
      }
      // That page's routes. Only the files it names, by the patterns in identity-shelf.mjs; every
      // change through the workspace's writer and lock, kept as a version of its own.
      if(route==='/api/identity'||route.startsWith('/api/identity/')){
        if(route==='/api/identity'&&req.method==='GET')return send(res,200,shelf.overview());
        if(route==='/api/identity/removed'&&req.method==='GET')return send(res,200,{data:await shelf.removedRules()});
        if(route==='/api/identity/item'&&req.method==='GET')return send(res,200,shelf.read(url.searchParams.get('target')));
        if(route==='/api/identity/history'&&req.method==='GET')return send(res,200,{data:await shelf.versions(url.searchParams.get('target'))});
        // Beside the profile pages: what else the assistant can look up, as its own tools count it.
        if(route==='/api/identity/notebook'&&req.method==='GET')return send(res,200,notebookTotals({store,query}));
        // The instructions connected AI apps receive (get_user_profile): records, kept as records.
        if(route==='/api/identity/instructions'&&req.method==='GET')return send(res,200,{data:shelf.instructionList()});
        if(route==='/api/identity/rules-setting'&&req.method==='GET')return send(res,200,{new_rules:shelf.newRules()});
        if(route==='/api/identity/instruction-history'&&req.method==='GET')return send(res,200,{data:shelf.instructionVersions(url.searchParams.get('id'))});
        if(req.method!=='POST')return send(res,405,{error:'Use GET or POST'});
        const input=JSON.parse(await body(req,256*1024)),options={expected_hash:typeof input.expected_hash==='string'?input.expected_hash:undefined,by:'notebook'};
        if(route==='/api/identity/save')return send(res,200,await shelf.save(input.target,{text:input.text,fields:input.fields},options));
        if(route==='/api/identity/undo')return send(res,200,await shelf.undo(input.target,options));
        if(route==='/api/identity/restore')return send(res,200,await shelf.restore(input.target,String(input.version||''),options));
        if(route==='/api/identity/rule')return send(res,200,await shelf.addRule(input.fields||{},{by:'notebook'}));
        if(route==='/api/identity/remove')return send(res,200,await shelf.removeRule(input.target,options));
        if(route==='/api/identity/rules-setting')return send(res,200,await shelf.setNewRules(input.new_rules));
        if(route==='/api/identity/mark-who')return send(res,200,await shelf.markWho({by:'notebook'}));
        if(route==='/api/identity/gather-rules')return send(res,200,await shelf.gatherRules({by:'notebook'}));
        // "Bring it here": the text the assistant's program read first, its owner's own, moves into
        // the extra instructions, and from then on that file follows this page.
        if(route==='/api/identity/bring-soul-here')return send(res,200,await shelf.bringSoulHere({by:'notebook'}));
        if(route==='/api/identity/instruction')return send(res,200,await shelf.saveInstruction(input.instruction||{},options));
        if(route==='/api/identity/instruction-restore')return send(res,200,await shelf.restoreInstruction(String(input.id||''),String(input.version||''),options));
        return send(res,404,{error:'Unknown operation'});
      }
      if(route==='/api/setup'&&req.method==='POST'){const input=JSON.parse(await body(req));return send(res,200,{...await scheduler.configure({...input,owner:mediaSync.server()||device}),results:setupResults(store,await scheduler.tick({raise:true}))});}
      if(route==='/api/jobs/run'&&req.method==='POST'&&!originalRuntime){const input=JSON.parse(await body(req));if(typeof input.id==='string'&&(input.id==='memory-daily'||!store.get('jobs',input.id)))return send(res,202,scheduler.startRun(input.id));if(typeof input.id==='string')return send(res,200,{results:await scheduler.runAndWait(input.id)});return send(res,200,{results:await scheduler.tick()});}
      if(route==='/api/jobs/run'&&req.method==='POST'){const input=JSON.parse(await body(req));if(originalRuntime)return send(res,202,scheduler.startRun(input.id));return send(res,200,{results:await scheduler.tick()});}
      if(route==='/api/connections/recheck'&&req.method==='POST'){await jobExecutor(provider,query)({kind:'connection-check',id:'manual-connection-check',manual:true},{store,settings:store.get('settings','installation')||{}});return send(res,200,{connections:query.rows('connector_status').map(({id,ok,status,checked_at})=>({id,ok,status,checked_at}))});}
      if(route==='/api/jobs/update'&&req.method==='POST'){const input=JSON.parse(await body(req));return send(res,200,{data:originalRuntime?await scheduler.control(input):await controlRoutine(store,input,{device})});}
      if(route==='/api/jobs/add'&&req.method==='POST'){const input=JSON.parse(await body(req));return send(res,200,{data:originalRuntime?await scheduler.control(input,{enable:true}):await controlRoutine(store,input,{enable:true,device})});}
      // A full rebuild reads every file: in the background, so the notebook keeps answering.
      if(route==='/api/index/rebuild'&&req.method==='POST'){void store.verify().then(()=>index.rebuildBackground()).catch(()=>{});return send(res,202,{ok:true,started:true});}
      if(route==='/api/backup'&&req.method==='POST')return send(res,200,await backupRunner.run());
      if(route==='/api/backups'&&req.method==='GET'){
        const folder=path.join(store.state,'backups'),data=fs.existsSync(folder)?fs.readdirSync(folder).filter(id=>/^\d+$/.test(id)).flatMap(id=>{try{const manifest=JSON.parse(fs.readFileSync(path.join(folder,id,'backup.json'),'utf8'));return Array.isArray(manifest.files)?[{id,at:manifest.at,records:manifest.records}]:[];}catch{return [];}}).sort((a,b)=>b.id.localeCompare(a.id)):[];let nightly={};try{nightly=backupSchedule.status();}catch{}const {failures=0,last_error=null,last_success=null,retry_after=null}=nightly;return send(res,200,{data,nightly:{failures,last_error,last_success,retry_after}});
      }
      if(route==='/api/restore-copy'&&req.method==='POST'){
        const input=JSON.parse(await body(req));if(!/^\d+$/.test(input.backup_id||''))throw Error('Choose one saved backup');
        const result=await recoveryRunner.run(path.join(store.state,'backups',input.backup_id));return send(res,200,result);
      }
      if(route==='/api/import'&&req.method==='POST')return send(res,200,importExport(query,JSON.parse(await body(req,100*1024*1024))));
      if(route==='/api/export')return send(res,200,exportRecords(store));
      if (route === '/api/search') {
        const controller=new AbortController(),abort=()=>{if(!res.writableEnded)controller.abort();};req.once('aborted',abort);res.once('close',abort);
        try {
          const types=url.searchParams.get('types')?.split(',').filter(Boolean)||null,passages=!types?.includes('note_chunks');
          const found=await index.searchHybrid(url.searchParams.get('q') || '',{limit:Number(url.searchParams.get('limit'))||200,types:types?.includes('notes')&&passages?[...types,'note_chunks']:types,wordsOnly:url.searchParams.get('mode')==='words',expandWords:url.searchParams.get('expand')==='1',signal:controller.signal});
          let data=passages?index.passagesAsNotes(found.rows):found.rows;
          // Search lists need dates, flags and a preview, never every complete
          // note body. Keep previews distinct so the editor fetches fresh text.
          if(url.searchParams.get('format')==='notes')data=data.flatMap(hit=>{
            if(hit.type!=='notes')return [];const note=store.get('notes',hit.id);if(!note||note.removed_at||note.is_trashed)return [];
            const {content,...fields}=note;return [{...fields,content_preview:String(content||'').slice(0,800),similarity:hit.similarity??null,match_source:hit.via==='passage'?'media':'note',snippet:hit.snippet}];
          });
          if(controller.signal.aborted)return;
          return send(res,200,{data,mode:found.mode,note:found.note||null,error:null});
        } finally {req.off('aborted',abort);res.off('close',abort);}
      }
      if(route==='/api/embeddings'){
        if(req.method==='GET'){const config=embeddingConfig(store.state);return send(res,200,{configured:!!config,url:config?.url||null,model:config?.model||null,dimensions:config?.dimensions||null,has_key:!!config?.key,status:index.meaning?.status||null});}
        if(req.method==='DELETE'){saveEmbeddingConfig(store.state,null);connectMeaning(null);return send(res,200,{configured:false});}
        if(req.method==='POST'){
          const input=JSON.parse(await body(req)),savedEmbedding=embeddingConfig(store.state),newUrl=String(input.url||'').trim();
          // The saved key goes only to the address it was saved for, as /api/provider does; a new address needs its own key.
          const same=u=>baseAddress(u).replace(/\/embeddings$/,''),sameAddress=!!savedEmbedding&&!!newUrl&&same(newUrl)===same(savedEmbedding.url);
          const config={url:newUrl,key:String(input.key||(sameAddress?savedEmbedding.key:'')||''),model:String(input.model||'').trim(),...(Number(input.dimensions)>0?{dimensions:Number(input.dimensions)}:{})};
          if(!config.url||!config.model)throw new Error('Give the embeddings address and model');
          if(savedEmbedding?.key&&!input.key&&newUrl&&!sameAddress)throw new Error('This is a new address. Enter the key for it; the saved key is not sent there.');
          const {vectors}=await embedder(config)(['Godspeed Mission Control connection check']);
          saveEmbeddingConfig(store.state,config);connectMeaning(config);void meaningRound();
          return send(res,200,{configured:true,model:config.model,dimensions:vectors[0].length});
        }
        return send(res,405,{error:'Use GET, POST or DELETE'});
      }
      // A write puts the rows it changed into the search index itself. Reading
      // every record and every workspace file to rebuild it, which is what a
      // save used to wait for, cost more than the save; the file watcher still
      // arms a full refresh for whatever other programs write.
      if (route === '/api/query' && req.method === 'POST') { if(!firstQueryTraced){firstQueryTraced=true;console.error(startupTrace('first-authenticated-query'));} const input=JSON.parse(await body(req)),result=await query.executeAsync(input); if(input.table==='notes'&&Array.isArray(result.data)&&(input.operation==='delete'||[].concat(input.values||[]).some(v=>v?.is_trashed===true||v?.removed_at)))await retireShares(store,result.data.map(n=>n.id)); return send(res, 200, result); }
      if(route==='/api/chat-state'&&req.method==='POST'){
        const input=JSON.parse(await body(req));
        return send(res,200,await saveConversationState(store,input,{asyncWriter:true}));
      }
      if (route === '/api/rpc' && req.method === 'POST') { const input = JSON.parse(await body(req)); const data = query.rpc(input.rpc, input.args); return send(res, 200, { data, error: null }); }
      if (route === '/api/structural' && req.method === 'POST') { const input = JSON.parse(await body(req)), data = store.structural(input.type, input.id, input.action, input.options); if (input.type === 'notes' && input.action === 'remove') await retireShares(store, [input.id]); return send(res, 200, { data, error: null }); }
      if (route === '/api/media/upload' && req.method === 'POST') {
        // The note editor holds files to the same limit (shared/media-limits.mjs).
        const tooLarge=`This file is too large. Max is ${MEDIA_UPLOAD_MAX_MB} MB. Keep the file outside the notebook and add a link to it instead.`;
        const {form,file}=await multipartFile(req,tooLarge);
        const original = String(form.get('path') || file.name || 'media'), data = Buffer.from(await file.arrayBuffer()), digest = hash(data);
        // A PDF's text read in the browser. Note attachments can be long
        // (a contract, a manual); a chat attachment is held to 60,000 characters
        // where it is used (chatAttachments).
        const extractedText=form.get('extracted_text');if(extractedText!=null&&(typeof extractedText!=='string'||extractedText.length>1000000||file.type!=='application/pdf'))throw new Error('Invalid extracted PDF text');
        const target = mediaObjectName(digest, original);
        atomic(path.join(mediaRoot, target), data);
        const previous=findMedia(media,original);
        if(previous&&!previous.removed&&previous.mapping.sha256!==digest)throw new Error('This media path already has different content. Choose a new path; both binaries were retained.');
        const saved={ path: original, file: target, sha256: digest, size: data.length, contentType: file.type,...(extractedText?{extractedText:extractedText.replace(/\r\n?/g,'\n')}:{}) };
        atomic(path.join(mediaRoot, hash(original) + '.mapping.json'), JSON.stringify(saved));
        keepMedia(carried,saved,data);
        return send(res, 200, { data: { path: original, fullPath: original, id: digest }, error: null });
      }
      if(route==='/api/media/remove'&&req.method==='POST'){
        const input=JSON.parse(await body(req)),at=new Date().toISOString();for(const original of input.paths||[]){const file=path.join(mediaRoot,hash(original)+'.mapping.json');if(fs.existsSync(file)){const mapping=JSON.parse(fs.readFileSync(file,'utf8'));mapping.removed_at=at;atomic(file,JSON.stringify(mapping));}removeCarried(carried,original,at);}return send(res,200,{data:[],error:null});
      }
      if (route.startsWith('/api/media/file/') && req.method === 'GET') {
        const original = decodeURIComponent(route.slice('/api/media/file/'.length)), found = findMedia(media, original);
        if(!found)return send(res,404,{error:'Media not found'});
        if(found.removed)return send(res,404,{error:'Media removed'});
        const keptElsewhere=()=>{res.writeHead(404,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>File kept on another computer</title><body style="font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.3rem">This file is kept on the computer where it was added.</h1><p>Open it on that computer, or make the file smaller than '+MEDIA_CARRY_MAX_MB+' MB so it can travel to this one.</p></body></html>');};
        return sendFile(res, req, found.file, { 'Content-Type': found.mapping.contentType || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }, found.mapping.size>CARRY_LIMIT ? keptElsewhere : null);
      }
      if(route==='/api/media/kept-here'&&req.method==='GET')return send(res,200,{data:keptHere(media)});
      if(route==='/api/media/kept-elsewhere'&&req.method==='GET')return send(res,200,{data:keptElsewhere(media)});
      if(route==='/api/media/missing-here'&&req.method==='POST'){const paths=JSON.parse(await body(req))?.paths;if(!Array.isArray(paths)||paths.length>MEDIA_PRESENCE_BATCH_SIZE||paths.some(p=>typeof p!=='string'))throw new Error('Invalid media paths');return send(res,200,{data:missingHere(media,paths)});}
      if(route==='/api/media/presence'&&req.method==='POST'){const paths=JSON.parse(await body(req))?.paths;if(!Array.isArray(paths)||paths.length>MEDIA_PRESENCE_BATCH_SIZE||paths.some(p=>typeof p!=='string'))throw new Error('Invalid media paths');return send(res,200,{data:mediaPresence(media,paths)});}
      if(route==='/api/chat/transcribe'&&req.method==='POST'){
        if(dictationBusy)return send(res,429,{error:'Another recording is being transcribed. Please try again shortly.'});
        dictationBusy=true;
        try{const descriptor=fs.existsSync(assistantPath)?JSON.parse(fs.readFileSync(assistantPath,'utf8').replace(/^\uFEFF/,'')):null;return send(res,200,await transcribeRecording(descriptor,store.root,await body(req,8*1024*1024),String(req.headers['content-type']||'')));}finally{dictationBusy=false;}
      }
      // With no AI connected (the same test as runtimeConfigured in /api/status), the picker says so instead of naming a "Connected model" (#563).
      if(route==='/api/chat/options'&&req.method==='GET'){
        // Reading the state follows a saved connection repaired or replaced on disk (#826), so the
        // model named below is the saved one, not the one loaded before the change. This first read
        // decides the settings-only branch; the read at the end is fresh, after the awaited check.
        const savedAvailability=chatAIAvailability();
        if(domains.provider&&!assistantMissing&&settingsOnlyAI()&&savedAvailability!=='unreadable'){const options=provider?.options?await provider.options():{current:'Connected model',models:[{id:'',efforts:[]}]};return send(res,200,{connected:true,usable:false,availability:'settings-only',...options});}
        if(!domains.provider||assistantMissing)return send(res,200,{connected:false,usable:false,current:'No AI connected',models:[{id:'',efforts:[]}]});
        // A saved connection Settings cannot be read (#826): it is answered here, before anything is
        // asked of the connection loaded before the damage. It names no model (the saved one cannot
        // be read), and nothing is spent on it, not even the paced check.
        if(savedAvailability==='unreadable')return send(res,200,{connected:true,usable:false,availability:'unreadable',current:'',models:[{id:'',efforts:[]}]});
        let options=provider?.options?await provider.options():{current:'Connected model',models:[{id:'',efforts:[]}]};
        if(provider?.check){
          // A read may ask for a fresh check (the Dashboard's arrival, #822): it still shares the
          // in-flight check, but jumps the five-second pacing other reads keep (#794). A check that
          // costs a billed chat (the assistant runtime's, #905) is run only by reads that ask for
          // one, so idle pages never bill it (#762).
          // A forced check is a paid turn, so a page on another website (an image tag, say) cannot ask for one: the browser says where a request came from, and a program sends nothing.
          const fromHere=!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin';
          if(!chatAICheck&&((fromHere&&url.searchParams.has('check'))||(!provider.checkBilled&&Date.now()-lastChatCheckAt>=5000))){
            lastChatCheckAt=Date.now();
            chatAICheck=(async()=>{try{await provider.check();}catch(error){console.error('Godspeed Mission Control: the chat AI connection check failed:',error.message);}})().finally(()=>{chatAICheck=null;});
          }
          if(chatAICheck)await chatAICheck;
        }
        // Refused and outage are told apart, and a real chat request newer than the check counts too (#590).
        {const availability=chatAIAvailability();return send(res,200,{connected:true,usable:availability==='ready',availability,...options});}
      }
      if(route==='/api/chat/stop'&&req.method==='POST'){const input=JSON.parse(await body(req));chatRequests.get(input.id)?.abort();return send(res,200,{ok:true});}
      if (route.startsWith('/api/functions/') && req.method === 'POST') {
        const name=route.slice('/api/functions/'.length),input=JSON.parse(await body(req));
        // A chat summary is read-only (Domains.summarizeChat): no message, receipt or retained conversation.
        const isAddonChat=name===ADDON_CHAT_FUNCTION;
        const discussing=isAddonChat&&input.discussion!==undefined;
        const retainChat=RETAINED_NOTEBOOK_CHAT_FUNCTIONS.includes(name)&&input.mode!=='summarize';
        const isChat=(isAddonChat&&(discussing||input.mode!=='summarize'))||retainChat,id=isChat?input.request_id:undefined;
        // A saved connection the notebook can no longer read (#826): every chat function, a summary
        // included, says what Settings says and asks the provider loaded before the damage nothing.
        // Read before the settings-only check: with the file damaged, its advice cannot be followed.
        if(NOTEBOOK_CHAT_FUNCTIONS.includes(name)&&domains.provider&&!assistantMissing&&chatAIAvailability()==='unreadable')throw new Error(AI_CONNECTION_UNREADABLE_STATUS);
        if(isChat&&domains.provider&&!assistantMissing&&settingsOnlyAI()&&(discussing||(isAddonChat&&input.draft)||!savedBriefAnswer(store,input.message||input.messages?.filter(m=>m.role==='user').at(-1)?.content||'')))throw new Error(SETTINGS_ONLY_AI_STATUS+'. '+SETTINGS_ONLY_AI_HELP);
        if(isChat&&id&&(!/^[a-f0-9-]{36}$/.test(id)||chatRequests.has(id)))throw new Error('Invalid chat request');
        const receiptId=retainChat&&id?'chat-request-'+id:null,requestHash=hash({name,input}),previous=receiptId?store.get('command_receipts',receiptId):null;
        if(previous){if(previous.request_hash!==requestHash)throw Error('Chat retry differs from the retained request');if(previous.state==='verified')return send(res,200,{data:previous.result,error:null});throw Error('This interrupted chat request needs review before replay');}
        const controller=new AbortController();if(isChat&&id)chatRequests.set(id,controller);
        const isSearch=name==='search-notes-semantic',abortSearch=()=>{if(!res.writableEnded)controller.abort();};
        if(isSearch){req.once('aborted',abortSearch);res.once('close',abortSearch);}
        try{
          if(retainChat){
            const person=input.contact_id||input.person_id||input.personId;
            if(person){input.contact_id=person;input.person_id=person;input.conversation_id='notebook:person:'+person;}
            input.message||=input.messages?.filter(m=>m.role==='user').at(-1)?.content||'';
            input.conversation_id||='notebook:'+(input.note_id?'note:'+input.note_id:input.collection_id?'collection:'+input.collection_id:'general');
            await store.withLockAsync(()=>{
              bindConversationSession(store,input);
              const sourceId=id?'chat-input-'+id:undefined;
              if(!sourceId||!store.get('conversation_messages',sourceId))store.saveUnderLock('conversation_messages',{id:sourceId,role:'user',content:input.message,conversation_id:conversationRuntimeId(input),note_id:input.note_id||null,contact_id:input.person_id||null,source_app:'notebook-chat'});
            },{signal:controller.signal});
          }
          if(receiptId)await store.saveAsync('command_receipts',{id:receiptId,state:'attempted',request_hash:requestHash},undefined,{signal:controller.signal});
          const options=isAddonChat?{session:addonSession(req)}:name==='conversation-chat'?{allowDiscordSource:auth.authorized(req)}:undefined;
          const data=name.startsWith('mc-api-keys')?apiKeys.invoke(name,input):await domains.invoke(name,{...input,...(isChat||isSearch?{signal:controller.signal}:{})},options);
          if(retainChat)await retainCompletedConversation(store,input,data,{asyncWriter:true,signal:controller.signal});
          if(receiptId)await store.saveAsync('command_receipts',{id:receiptId,state:'verified',result:data},undefined,{signal:controller.signal});
          return send(res,200,name==='backfill-media-analysis'?data:{data,error:null});
        }catch(raw){
          const error=isChat?stoppedReply(controller,raw):raw;
          if(receiptId&&store.get('command_receipts',receiptId)?.state==='attempted')await store.saveAsync('command_receipts',{id:receiptId,state:'needs_review',error:error.message,...(error.code==='UNAUTHORIZED_OPERATION'?{rejected_operation_type:error.operation_type,source_quote_matches:error.source_quote_matches}:{})});
          // Every AI failure is already the one plain sentence a person reads: Domains.invoke
          // translated it (core/ai-outcome.mjs), for this route and for every other one, so no
          // route builds its own AI error text (#861). The chats' live state reads the cause where
          // the provider is tracked (trackAIHealth): an answer the AI gave but that could not be
          // used says nothing about whether the AI answers (ai-health.mjs aiFailure), so it is left
          // alone here, like every other failure the route itself has already recorded.
          throw error;
        }finally{if(isChat&&id)chatRequests.delete(id);if(isSearch){req.off('aborted',abortSearch);res.off('close',abortSearch);}}
      }
      if (route.startsWith('/api/')) return send(res, 404, { error: 'Unknown operation' });
      const requested = path.resolve(uiRoot, '.' + route); if (requested !== uiRoot && !requested.startsWith(uiRoot + path.sep)) return send(res, 403, { error: 'Invalid path' });
      const file = fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(uiRoot, 'index.html');
      if (!fs.existsSync(file)) return send(res, 503, { error: 'Build the notebook frontend first' });
      const mime = staticTypes[path.extname(file).toLowerCase()] || 'application/octet-stream';
      // Built files under assets/ carry their content hash in their name, so a
      // browser may keep them; without this it fetched 1.8 MB of script again
      // on every page load. index.html is always checked, so a new build shows.
      const cache = file.startsWith(path.join(uiRoot,'assets')+path.sep) ? 'public, max-age=31536000, immutable' : 'no-cache';
      // Only the notebook itself may frame its pages: another site could show
      // them in a frame made to look like something else (7 October 2026).
      return sendFile(res, req, file, { 'Content-Type': mime, 'Cache-Control': cache, 'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"frame-ancestors 'self'",'X-Frame-Options':'SAMEORIGIN' });
    } catch (e) {
      // A reply already under way cannot carry an error; it is cut off instead
      // (writing headers twice stopped the server until 6 October 2026).
      if (res.headersSent) { console.error('Godspeed Mission Control: '+req.method+' '+String(req.url).split('?')[0]+' failed after the reply started:', e); res.destroy(); return; }
      if (e?.tooLarge) return refuseTooLarge(req, res, e.tooLarge);
      // Every AI failure left says its one plain sentence here, for the routes whose errors do not
      // pass through Domains.invoke: the browser chat, and the connection tests above (#861).
      const shown = userFacing(plainAIError(e), [store.root, store.state, mediaRoot, uiRoot, os.homedir(), os.tmpdir()]);
      if (!shown || e instanceof SyntaxError) console.error('Godspeed Mission Control: '+req.method+' '+String(req.url).split('?')[0]+' failed:', e);
      // An answer the AI gave but that could not be used leaves the operator one plain line, so the
      // shape the provider actually answered is not lost with it (#861 review R3): the sentence the
      // person sees says nothing about what was wrong.
      if (e?.aiCause==='unusable') console.error('Godspeed Mission Control: '+req.method+' '+String(req.url).split('?')[0]+' could not use the AI\'s answer: '+e.message);
      send(res, e.status || (e.code === 'CONFLICT' ? 409 : 400), { error: shown || 'Something went wrong on the server. The details are in its log.', ...(shown && e.code ? { code: e.code } : {}) });
    }
  };
  let firstQueryTraced=false;
  const listen = (server, port, host) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const server = http.createServer(handle(remote, auth));
  const upgradeFor=(door,remote,auth)=>door.on('upgrade',(req,socket,head)=>{try{const route=new URL(req.url,'http://localhost').pathname;if(/^\/addons\//.test(route)&&!refusedVisit(remote,req,route)&&auth.authorized(req))pages.upgrade(req,socket,head);else socket.destroy();}catch{socket.destroy();}});
  upgradeFor(server,remote,auth);
  // An older notebook gains its missing routines before the server answers, so Settings lists them at once.
  try{await scheduler.ensureStartingJobs?.();}catch{}
  await listen(server, port, host);
  console.error(startupTrace('main-door-listening'));
  // The link an assistant gives when asked for the notebook (get_notebook_link), with the port this door really has.
  domains.notebookAddress = () => notebookAddress({ port: server.address().port });
  // The food tracker's table (D-321 step 5): a notebook without it (the Windows set-up and the
  // one-click image do not run install-native-notebook.sh) fetches it once, a minute after it starts,
  // in the background, checked against its pinned checksum. Never under the test runner, never with
  // GODSPEED_FOOD_TABLE=off; a failure is one line in the log and nothing else.
  // Deadlines finished before 2.0.0-beta.15 get their timeline status and scores when the notebook
  // starts after the update, not when the deadline copy next happens to run (core/due-copy.mjs,
  // repairTimelineAtStart; 2 November 2026). In the background, two seconds after the door opened,
  // waiting for the workspace without holding the notebook up; nothing to do costs one read.
  // GODSPEED_TIMELINE_REPAIR=off switches it off; under the test runner it runs only when a test asks.
  const timelineRepairWanted = process.env.GODSPEED_TIMELINE_REPAIR !== 'off' && (!process.env.NODE_TEST_CONTEXT || process.env.GODSPEED_TIMELINE_REPAIR === 'on');
  // Shutting down cancels a repair still waiting for the workspace and waits for one already
  // writing (it runs to its end under the lock), and a timer that never fired settles as closed.
  let timelineRepairTimer = null, timelineRepairDone = null;
  const timelineRepairStop = new AbortController();
  const timelineRepair = !timelineRepairWanted ? Promise.resolve({ skipped: 'off' }) : new Promise(resolve => {
    timelineRepairDone = resolve;
    timelineRepairTimer = setTimeout(() => {
      timelineRepairTimer = null;
      resolve(repairTimelineAtStart(store, { signal: timelineRepairStop.signal }).then(async report => {
        // The old world files (#90): taken into the records and retired, the same quiet way.
        await takeInWorldAtStart(store, { signal: timelineRepairStop.signal }).catch(error => { if (!timelineRepairStop.signal.aborted) console.error('Godspeed Mission Control: the old world files were not taken into the notebook this time (the next start does it): ' + error.message); });
        if (report?.corrected?.length) console.log('Godspeed Mission Control: ' + report.corrected.length + ' finished deadline(s) now show their status and scores in the timeline.');
        return report;
      }).catch(error => {
        if (timelineRepairStop.signal.aborted) return { skipped: 'closed' };
        console.error('Godspeed Mission Control: the finished deadlines were not given their timeline scores this time (the next deadline run does it): ' + error.message);
        return { failed: error.message };
      }));
    }, 2000);
    timelineRepairTimer.unref?.();
  });
  const stopTimelineRepair = async () => {
    if (timelineRepairTimer) { clearTimeout(timelineRepairTimer); timelineRepairTimer = null; timelineRepairDone?.({ skipped: 'closed' }); }
    timelineRepairStop.abort();
    await timelineRepair;
  };
  // Only the HTTPS proxy on this machine reaches the web door. A door that cannot open
  // (its port taken) leaves the notebook running for everything on this machine; the
  // installer's check of the web address then says so.
  let webServer = null;
  if (web) {
    webServer = http.createServer(handle(true, web.auth, true));
    upgradeFor(webServer, true, web.auth);
    try { await listen(webServer, web.port, '127.0.0.1'); }
    catch (error) { console.error('Godspeed Mission Control: the web address\'s door on port ' + web.port + ' could not open: ' + error.message); webServer = null; }
  }
  // The watchers say what changed. Now and then the store compares every
  // file's size and time with what it read, and the index re-reads the
  // workspace, in case a watcher missed something (it can, under load).
  // Vectors for new and changed notes, a batch every 20 seconds while there is work.
  const meaningRound=async()=>{if(menerioImport.mutating||!index.meaning?.ready)return;try{await index.meaning.step({budget:512});}catch{}};
  const meaningTimer=setInterval(()=>{void meaningRound();},20000);meaningTimer.unref?.();
  // New and changed notes are processed on the machine that runs the routines.
  const processing=domains.processing=new NoteProcessing({store,query,domains,device});
  const processingTimer=setInterval(()=>{if(!menerioImport.mutating)void processing.tick().catch(()=>{});},60000);processingTimer.unref?.();
  const backupSchedule=new BackupSchedule({store,runner:backupRunner,device}),backupTimer=setInterval(()=>{if(!menerioImport.mutating)void backupSchedule.tick().catch(()=>{});},600000);backupTimer.unref?.();
  const automaticTimer=setInterval(()=>{if(!menerioImport.mutating)void automaticUpdate.tick().catch(()=>{});},60000);automaticTimer.unref?.();
  const factTimer=setInterval(()=>{if(!menerioImport.mutating)void factClosing.tick().catch(()=>{});},600000);factTimer.unref?.();
  // Finished journal tasks become moments (core/journal-moments.mjs).
  const journalMoments=new JournalMoments({store,query,device}),journalMomentsTimer=setInterval(()=>{if(!menerioImport.mutating)void journalMoments.tick().catch(()=>{});},60000);journalMomentsTimer.unref?.();
  const interval = setInterval(() => { if (!menerioImport.mutating) void store.verify().then(()=>index.rebuildBackground()).catch(()=>{}); }, 600000);
  const jobs=setInterval(()=>{if(!menerioImport.mutating&&!assistantMissing)scheduler.tick().catch(()=>{});},30000);
  const syncTimer=setInterval(()=>{if(!menerioImport.mutating&&fs.existsSync(path.join(store.state,'sync-config.json')))void syncRunner.run();},60000);
  const mediaTimer=setInterval(()=>{if(!menerioImport.mutating){carry();mediaSync.reconcile();}},60000);
  const telegram=!originalRuntime&&process.env.GODSPEED_TELEGRAM==='on'&&process.env.GODSPEED_CANDIDATE_BOT_TOKEN&&process.env.GODSPEED_CANDIDATE_BOT_OWNER?new Telegram({store,domains,token:process.env.GODSPEED_CANDIDATE_BOT_TOKEN,owner:process.env.GODSPEED_CANDIDATE_BOT_OWNER,loginLink:process.env.GODSPEED_BROWSER_ORIGIN?destination=>{const code=randomBytes(32).toString('hex');loginLinks.set(code,Date.now()+300000);return process.env.GODSPEED_BROWSER_ORIGIN+'/login/'+code+'?next='+encodeURIComponent(destination);}:undefined}):null;
  const telegramTimer=telegram?setInterval(()=>{if(!menerioImport.mutating)telegram.tick().catch(()=>{});},3000):null;
  scheduler.deliver=telegram?(id,result)=>telegram.deliver(id,result):null;
  let debounce,indexDebounce;const watchers=new Map(),rewatches=new Map(),changedFiles=new Set(),acted=new Map();
  // A changed workspace file is read into the index on its own; the store
  // watches its records itself. An owner's page in the notebook folder is a
  // file to the index too. Any change schedules a sync round.
  const changed=root=>(event,name)=>{
    if(menerioImport.mutating)return;
    const relative=name==null?null:(root?root+'/':'')+String(name).replaceAll('\\','/');
    if(relative!==null&&(relative.split('/').some(part=>part.startsWith('.'))||relative.endsWith('.tmp')))return;
    // A file that was only read (a backup, a scanner, the index's own pass; on Windows the system reports a
    // changed access time as a change) is the file this handler last acted on: one stat, nothing else (#1720).
    // It is never judged by what the index or the store read: they may have read an edit before its event came,
    // and the assistant's identity file and the sync round still have to follow that edit. A file is acted on
    // once for each identity; the index is asked to read it only if it does not hold these bytes already.
    let held=false;
    if(relative!==null){
      let stat=null;try{stat=fs.lstatSync(path.join(store.root,...relative.split('/')),{bigint:true});}catch{}
      const id=stat?identityNow(stat):null;
      if(id&&sameFile(acted.get(relative),id))return 'unchanged';
      if(id)acted.set(relative,id);else acted.delete(relative);
      held=!!stat&&index.unchangedFile(relative,stat);
    }
    if(!held)changedFiles.add(relative===null?'*':relative);
    // The extra instructions changed by anything: the assistant's own identity file follows them.
    if(root==='assistant')followPersona();
    if(changedFiles.size){clearTimeout(indexDebounce);indexDebounce=setTimeout(()=>{
      if(menerioImport.mutating)return;
      const names=[...changedFiles];changedFiles.clear();
      if(names.includes('*')){void index.rebuildBackground().catch(()=>{});return;}
      try{store.scan();index.refreshFiles(names);}catch{}
    },750);}
    if(fs.existsSync(path.join(store.state,'sync-config.json'))){clearTimeout(debounce);debounce=setTimeout(()=>{if(!menerioImport.mutating)void syncRunner.run();},5000);}
  };
  // Private backups and Git merge workspaces are outside the watched knowledge.
  // A watcher that fails (the resource failures the error channel carries, and a
  // durable root replaced under its own watch) is dropped here, the whole root is
  // rebuilt, and the root is watched again after a second, like the store's own
  // recovery: left in the map it would block the rootWatcher's re-watch route for
  // the life of the process and the root would go dark. The watcher is stored
  // before the error handler is attached, because watchTree replays a
  // construction failure on attach and the identity guard needs the entry in the
  // map to evict the dead watcher. The re-entry is asynchronous (from the timer
  // or from the rootWatcher's callback), so a root that still cannot be watched
  // one second later (a watch budget or handle table still exhausted, a folder
  // raced between the existsSync guard and the watch) would throw out of the
  // timer into the process's uncaughtException exit. The retry is contained the
  // way the store contains its own recovery (records/store.mjs): give up for
  // now, try again after another second; the rebuild the eviction signalled
  // already covered the gap; the re-arm signals the same rebuild again, so what
  // was written while no watcher was armed is read too, whatever the attempt's
  // outcome. The timer is kept in `rewatches` so close() can
  // cancel it: a re-arm that outlives the service would construct a live watcher
  // for a closed one. The startup call below stays unguarded: failing to watch a
  // root at startup is a failure to start.
  // A root may be re-armed from the eviction, the timer's own catch and the
  // rootWatcher within the same second: the pending timer is cancelled first,
  // so one chain retries per root and close() can cancel the one that is there.
  const rearm=name=>{clearTimeout(rewatches.get(name));rewatches.set(name,setTimeout(()=>{try{watchRoot(name);}catch{rearm(name);}changed(name)('rename',null);},1000).unref?.());};
  const watchRoot=name=>{
    const folder=path.join(store.root,name);
    if(watchers.has(name)||!fs.existsSync(folder))return;
    const watcher=watchTree(folder,changed(name));
    watchers.set(name,watcher);
    watcher.on('error',()=>{try{watcher.close();}catch{}if(watchers.get(name)===watcher){watchers.delete(name);changed(name)('rename',null);rearm(name);}});
  };
  // A root that cannot be watched yet is tried again by `reconcile`; only a
  // permission failure is let through, anything else still fails the start.
  const watchRootOrWait=name=>{try{watchRoot(name);}catch(error){if(!isUnreadable(error))throw error;}};
  for(const name of durableRoots)watchRootOrWait(name);
  // A manual or extra instructions changed by anything (a sync from another machine, a session, an
  // editor) bring the assistant's own identity file in step with them (assistant-soul.mjs).
  let soulDebounce;const followPersona=()=>{clearTimeout(soulDebounce);soulDebounce=setTimeout(()=>{try{shelf.followPersona();}catch{}},2000);soulDebounce.unref?.();};
  const onRootEvent=(event,name)=>{
    const first=name==null?null:String(name).split(/[\\/]/)[0];
    if(durableRoots.includes(first)){try{watchRoot(first);}catch{rearm(first);}changed(first)(event,null);}
    else if(durableFiles.includes(first)){changed('')(event,first);if(first==='AGENTS.md')followPersona();}
  };
  const inodeOf=()=>{try{return fs.statSync(store.root).ino;}catch{return null;}};
  let rootWatcher=null,rootInode=inodeOf();
  const openRootWatcher=()=>{const watcher=fs.watch(store.root,onRootEvent);watcher.on('error',()=>{});return watcher;};
  try{rootWatcher=openRootWatcher();}catch(error){if(rootInode!==null&&error?.code!=='ENOENT')throw error;}
  // Once a second: a folder that appeared (a durable root created after start,
  // including one under a parent such as routines/) or could not be watched yet
  // is watched now; and the workspace folder itself, replaced under the running
  // notebook, leaves every watcher on a folder that no longer exists, so all of
  // them are armed again against the new one and the index is read in full.
  const reconcile=setInterval(()=>{
    if(menerioImport.mutating)return;
    const inode=inodeOf();
    if(inode===null)return;
    if(inode!==rootInode){
      // The new folder's watcher and the notes store are armed before anything
      // else is torn down and before the inode is remembered: a failure here (a
      // folder or its notes folder not yet readable or writable, no handles
      // left) is retried on the next tick, never thrown out of the timer.
      let next;try{next=openRootWatcher();}catch{return;}
      try{store.unwatch();store.watch();}catch{store.unwatch();try{next.close();}catch{}return;}
      rootInode=inode;
      try{rootWatcher?.close();}catch{}
      rootWatcher=next;
      for(const watcher of watchers.values()){try{watcher.close();}catch{}}
      watchers.clear();
      for(const timer of rewatches.values())clearTimeout(timer);
      rewatches.clear();
      changed('')('rename',null);
    }
    for(const name of durableRoots){
      if(watchers.has(name))continue;
      try{watchRoot(name);}catch{continue;}
      if(watchers.has(name))changed(name)('rename',null);
    }
  },1000);reconcile.unref?.();
  let localServer = null;
  const close = async () => { closeAddonStreams(); await pages.close(); await stopTimelineRepair(); index.meaning?.close(); index.expansionWorker?.close(); if (localServer) await new Promise(resolve => localServer.close(resolve)); if (webServer) await new Promise(resolve => webServer.close(resolve)); clearInterval(meaningTimer);clearInterval(processingTimer);clearInterval(backupTimer);clearInterval(automaticTimer);clearInterval(factTimer);clearInterval(journalMomentsTimer);clearInterval(pruneTimer);stopIndexing();store.unwatch();githubSignIn.close();planSignIn?.cancel();clearTimeout(soulDebounce);await syncRunner.close();await menerioImport.close();clearInterval(reconcile);rootWatcher?.close();for(const watcher of watchers.values())watcher.close();watchers.clear();for(const timer of rewatches.values())clearTimeout(timer);rewatches.clear();clearTimeout(debounce);clearTimeout(indexDebounce);clearInterval(telegramTimer);clearInterval(interval);clearInterval(jobs);clearInterval(syncTimer);clearInterval(mediaTimer); await new Promise(resolve => server.close(resolve)); await index.close(); };
  // A container's main door listens on its network interface and always needs sign-in.
  // Add-ons and tools in that same container may use this opt-in, loopback-only door,
  // with the exact Host/Origin guards and API contract of a native local installation.
  if (localPort !== undefined && localPort !== null) {
    const localAuth = new WebAuth(store.state, { token, remote: false, now: authNow });
    localServer = http.createServer(handle(false, localAuth));
    upgradeFor(localServer, false, localAuth);
    try { await listen(localServer, Number(localPort), '127.0.0.1'); }
    catch (error) { await close(); throw error; }
  }
  try {
    const journalDoor=localServer||(!remote&&server);
    if(journalDoor){
      const {address,port:journalPort}=journalDoor.address();
      const journalHost=address.includes(':')?'['+address+']':address;
      atomic(path.join(store.state,'journal-notebook.json'),JSON.stringify({url:'http://'+journalHost+':'+journalPort+'/mcp'})+'\n');
    }
    // An entry queued while this notebook was down must get its next attempt
    // when the notebook comes back, even if nobody opens the journal first.
    startJournalDelivery(store.root);
  } catch {
    console.error('Godspeed Mission Control: the journal could not start delivering queued entries. They will be retried on the next journal command.');
  }
  const journalKit=fileURLToPath(new URL('../..',import.meta.url));
  if(installedWindowsJournalWorkspace(store.root,journalKit)){
    try { updateJournalLaunchers(path.join(journalKit,'third-party','addons','godspeed-journal')); }
    catch { console.error('Godspeed Mission Control: the installed journal launchers could not be updated.'); }
  }
  pages.start();
  if(originalRuntime&&!assistantMissing){
    workouts=new WorkoutsAddon({root:store.root,address:()=>{const address=(localServer||server).address();return address&&typeof address==='object'?'http://127.0.0.1:'+address.port:null;}});
    scheduler.setWorkouts(workouts);
  }
  return { workspaceEvent: changed, pages, server, store, index, query, domains, scheduler, sync, mediaSync, timelineRepair, address: server.address(), webAddress: webServer?.address() || null, localAddress: localServer?.address() || null, close };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.env.GODSPEED_WORKSPACE;
  if (!root) throw new Error('Set GODSPEED_WORKSPACE to your mission control folder');
  // A last line of defence. One request's stray rejected promise is written to
  // the log and the notebook keeps answering everyone else. An exception nothing
  // caught may have left anything half done, so it is logged and the process
  // ends for its supervisor (or systemd) to start a clean one. Until 6 October
  // 2026 a missing media file ended the process with no word in the log.
  process.on('unhandledRejection', error => console.error('Godspeed Mission Control: unhandledRejection, the server keeps running:', error));
  process.on('uncaughtException', error => { console.error('Godspeed Mission Control: uncaughtException, the server restarts:', error); process.exit(1); });
  // The note at the top of the folder (core/notebook-note.mjs): FULL-ALPHA.md becomes NOTEBOOK.md
  // here too if no init has renamed it yet and it never leaves this computer through Git, and both
  // names at once are said in this log once.
  try { (await import('../core/notebook-note.mjs')).settleNotebookNote(root, { say: line => console.error('Godspeed Mission Control: ' + line) }); }
  catch (error) { console.error('Godspeed Mission Control: the note at the top of your folder was not checked: ' + error.message); }
  // This machine's own name, never one shared by every PC (device-id.mjs).
  const {machineDevice,claimLegacyOwner}=await import('../core/device-id.mjs'),device=machineDevice(root);
  const service = await createService({ root, mediaRoot: process.env.GODSPEED_MEDIA_ROOT, host: process.env.GODSPEED_BIND || '127.0.0.1', port: Number(process.env.GODSPEED_PORT || 47831), webPort: process.env.GODSPEED_WEB_PORT || undefined, localPort: process.env.GODSPEED_LOCAL_PORT || undefined, token: process.env.GODSPEED_ACCESS_TOKEN,device:device.id });
  // At start, and on any later tick that finds the old shared name as the owner.
  const claim=service.scheduler.claimLegacy=async()=>{if(await claimLegacyOwner(service.store,device))console.log('This machine ('+device.id+') now runs the routines the old shared name "local" ran');};
  try{await claim();}catch(error){console.error('The routines of the old shared name "local" could not be taken over: '+error.message);}
  console.log('Godspeed Mission Control notebook listening on port ' + service.address.port + (service.webAddress ? ', and for its web address on port ' + service.webAddress.port : ''));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await service.close(); process.exit(0); });
}
