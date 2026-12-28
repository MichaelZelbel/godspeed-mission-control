import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync,spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {routineFiles,writeRoutineFiles} from '../core/starting-routines.mjs';
import {CHAT_TIDY_SCRIPT} from '../core/notebook-routines.mjs';

// THE NIGHT CHAT TIDY-UP (26 October 2026), the routine that summarises the long chat with the
// assistant while nobody waits for an answer (godspeed_routines.py, chat_tidy). Every rule it holds
// itself to is checked here against a seeded state.db and a stand-in for the assistant's running
// gateway, because the one thing this routine must never do is rewrite a conversation that is not
// the owner's chat or is still in use: on 26 October 2026 a hand test whose copy step failed went
// on to summarise the live chat instead of the copy.
//
// The stand-in is a process of its own that loads the real godspeed-chat-tidy plugin with a made-up
// gateway around it, so the request the routine leaves is read by the code that reads it on a real
// machine. It answers from a plan the test writes and records every request it took, so "it
// summarised nothing" is a fact about the record.
// The interpreter by its own full path, because the install names the assistant's Python by path
// (starting-routines.mjs, hermesRuntime) and the routine refuses anything it cannot find as a file.
const python=['python3','python'].reduce((found,p)=>{if(found)return found;
 try{return execFileSync(p,['-c','import sys;print(sys.executable)'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()||null;}catch{return null;}},null);
const temporary=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-chat-tidy-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const CHAT='chat-session-1',OTHER='other-session-2';
const PLUGIN=fileURLToPath(new URL('../assistant-files/godspeed-chat-tidy/__init__.py',import.meta.url));
const GATEWAY=`import importlib.util, json, os, sqlite3, sys, time, types

plan, record, plugin_file = json.load(open(sys.argv[1], encoding="utf-8")), sys.argv[2], sys.argv[3]
home = os.environ["HERMES_HOME"]
for name in ("gateway", "gateway.run_api", "gateway.platforms", "gateway.platforms.event"):
    sys.modules[name] = types.ModuleType(name)
sys.modules["gateway.platforms.event"].MessageEvent = lambda text, source: types.SimpleNamespace(text=text, source=source)
spec = importlib.util.spec_from_file_location("chat_tidy_plugin", plugin_file)
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)


def change(sql, *values):
    con = sqlite3.connect(os.path.join(home, "state.db"))
    con.execute(sql, values)
    con.commit()
    con.close()


class Store:
    def lookup_by_session_key(self, key):
        con = sqlite3.connect(os.path.join(home, "state.db"))
        row = con.execute("select entry_json from gateway_routing where session_key = ?", (key,)).fetchone()
        con.close()
        return row and types.SimpleNamespace(session_id=json.loads(row[0])["session_id"],
                                             origin=types.SimpleNamespace(platform=key.split(":")[2]))


class Runner:
    session_store, _running_agents = Store(), {plan["running"]: 1} if plan.get("running") else {}

    async def _handle_compress_command(self, event):   # what the gateway's own /compress does to the chat
        oldest = "rowid in (select rowid from messages where session_id = 'chat-session-1' order by timestamp limit ?)"
        if plan.get("delete"):    # an older Hermes: the summarised messages are gone
            change("delete from messages where " + oldest, plan["delete"])
        if plan.get("mark"):      # Hermes 1.0: they stay, marked, and the summary comes beside them
            change("update messages set active = 0, compacted = 1 where " + oldest, plan["mark"])
            change("insert into messages(session_id, timestamp, role, content, active, compacted) values ('chat-session-1', 1, 'user', 'the summary', 1, 0)")
        if plan.get("move_route_to"):
            change("update gateway_routing set entry_json = ?", json.dumps({"session_id": plan["move_route_to"]}))


real, seen = plugin.tidy, []


def tidy(asked):
    seen.append(asked)
    with open(record, "w", encoding="utf-8") as f:
        json.dump(seen, f)
    return plan["answer"] if "answer" in plan else real(asked)


runner = Runner()
plugin._runner, plugin.tidy = (lambda: runner), tidy
end = time.time() + 60
while time.time() < end:
    plugin._answer_requests()
    time.sleep(0.05)
`;

// The whole chat the routine could find: the routing table, the stored conversations, their messages
// and any open turn lease, in the tables the routine reads.
function seed(home,{routed=CHAT,tokens=174000,quietMinutes=60,lease=null,anchor=true,chain=null,marks=false}={}){
 const db=new DatabaseSync(path.join(home,'state.db'));
 db.exec('create table gateway_routing(scope text, session_key text, entry_json text);'
  +'create table sessions(id text primary key, model_config text, parent_session_id text);'
  +'create table messages(session_id text, timestamp real, role text, content text'+(marks?', active integer, compacted integer':'')+');'
  +'create table session_turn_leases(conversation_id text, expires_at real);');
 const now=Date.now()/1000;
 const config=tokens===null||!anchor?JSON.stringify({model:'x'}):JSON.stringify({model:'x',_usage_anchor:{prompt_tokens:tokens}});
 db.prepare('insert into gateway_routing values (?,?,?)').run(path.join(home,'sessions'),'agent:main:telegram:dm:4242',JSON.stringify({session_id:routed}));
 db.prepare('insert into sessions values (?,?,?)').run(CHAT,config,chain);
 if(chain)db.prepare('insert into sessions values (?,?,?)').run(chain,JSON.stringify({model:'x'}),null);
 db.prepare('insert into sessions values (?,?,?)').run(OTHER,JSON.stringify({model:'x',_usage_anchor:{prompt_tokens:120000}}),null);
 for(let i=0;i<4;i++)db.prepare('insert into messages(session_id,timestamp,role,content) values (?,?,?,?)').run(CHAT,now-quietMinutes*60-i*60,'user','a message of the chat');
 for(let i=0;i<3;i++)db.prepare('insert into messages(session_id,timestamp,role,content) values (?,?,?,?)').run(OTHER,now-5*3600-i*60,'user','a message of the other conversation');
 if(lease)db.prepare('insert into session_turn_leases values (?,?)').run(lease,now+600);
 db.close();
}

// A throwaway Hermes home with the routine's own files in it, exactly the ones the notebook writes,
// and the stand-in gateway running beside it (plan null: no gateway runs).
function home(t,{plan={},seeded={}}={}){
 const root=temporary(t),hermes=path.join(root,'hermes');
 fs.mkdirSync(hermes,{recursive:true});
 writeRoutineFiles(hermes,routineFiles({root,home:hermes,state:path.join(root,'.godspeed'),timezone:'Europe/Berlin',hermes:null}));
 seed(hermes,seeded);
 const planFile=path.join(root,'plan.json'),record=path.join(root,'record.json'),stand=path.join(root,'gateway.py');
 fs.writeFileSync(planFile,JSON.stringify(plan));fs.writeFileSync(stand,GATEWAY);
 // Run as the routine runs it: the small script file the notebook wrote, in the scripts folder.
 const run=(args=[])=>{
  const env={...process.env,PYTHONIOENCODING:'utf-8',HERMES_HOME:hermes};
  const gateway=plan&&spawn(python,[stand,planFile,record,PLUGIN],{env,stdio:'ignore',windowsHide:true});
  try{
   const r=spawnSync(python,[path.join(hermes,'scripts',CHAT_TIDY_SCRIPT),...args],
    {cwd:path.join(hermes,'scripts'),encoding:'utf8',windowsHide:true,timeout:120000,env});
   return {code:r.status,said:r.stdout||'',log:r.stderr||''};
  }finally{gateway&&gateway.kill();}
 };
 const asked=()=>{try{return JSON.parse(fs.readFileSync(record,'utf8'));}catch{return [];}};
 const left=()=>{try{return fs.readdirSync(path.join(hermes,'godspeed-chat-tidy-requests'));}catch{return [];}};
 const rows=id=>{const db=new DatabaseSync(path.join(hermes,'state.db'),{readOnly:true});
  const out=JSON.stringify([db.prepare('select * from sessions where id = ?').all(id),
   db.prepare('select * from messages where session_id = ? order by timestamp').all(id)]);db.close();return out;};
 return {root,hermes,run,asked,rows,left};
}
const KEY='agent:main:telegram:dm:4242';
const needs={skip:!python&&'needs Python'};

test('the long chat is summarised by the running gateway, and tidied only when it got shorter',needs,async t=>{
 const chat=home(t,{plan:{delete:2}});
 const before=chat.rows(OTHER);
 const {code,said,log}=chat.run();
 // What the pull request quotes: the routine's own log of a tidied chat.
 for(const line of log.trim().split('\n'))console.log('chat-tidy log: '+line);
 assert.equal(code,0,log);
 assert.equal(said,'','it says nothing to the person: its output is its log');
 assert.match(log,/chat chat-session-1: last prompt 174000 tokens, last message 60 min ago, open leases 0/);
 assert.match(log,/tidied in \d+ s: ok: chat-session-1; messages 4 -> 2/);
 assert.deepEqual(chat.asked(),[KEY+' '+CHAT],'one request, for the chat the routing table names');
 assert.deepEqual(chat.left(),[],'nothing is left in the folder');
 assert.equal(chat.rows(OTHER),before,'the second stored conversation is left byte-for-byte alone');
});

test('Hermes 1.0 keeps the summarised messages, marked: only what the assistant still sends counts',needs,async t=>{
 // Issue #1609: the table grew from 743 to 760 rows in a summary that left 17 of them in use, and the routine
 // called it "not tidied".
 const chat=home(t,{plan:{mark:3},seeded:{marks:true}});
 const {code,log}=chat.run();
 assert.equal(code,0,log);
 assert.match(log,/tidied in \d+ s: ok: chat-session-1; messages 4 -> 2/);
 assert.equal(JSON.parse(chat.rows(CHAT))[1].length,5,'every old message is still kept');
});

test('no second channel to the assistant is opened: Hermes 1.0 refuses one while its gateway runs',()=>{
 const runner=fs.readFileSync(new URL('../core/routine-scripts/godspeed_routines.py',import.meta.url),'utf8');
 assert.doesNotMatch(runner,/"tui_gateway\.entry"/);
});

test('a route that moves during the summary is logged and is never tidied',needs,async t=>{
 const chat=home(t,{plan:{delete:2,move_route_to:OTHER}});
 const {code,log}=chat.run();
 assert.equal(code,0,log);
 assert.match(log,/not summarised: refused: route moved/);
 assert.doesNotMatch(log,/tidied in/);
});

test('a refusal, or a chat that did not get shorter, is logged and is no failed run',needs,async t=>{
 const refused=home(t,{plan:{running:KEY}});
 const one=refused.run();
 assert.equal(one.code,0,one.log);
 assert.match(one.log,/not summarised: refused: a turn for this chat is running/);
 assert.doesNotMatch(one.log,/tidied/);
 const two=home(t,{plan:{}}).run();
 assert.equal(two.code,0,two.log);
 assert.match(two.log,/not tidied: ok: chat-session-1; messages 4 -> 4/);
 assert.doesNotMatch(two.log,/\btidied in\b/);
});

test('without a running gateway nothing is summarised, and no request waits for a later one',needs,async t=>{
 const chat=home(t,{plan:null});
 const {code,log}=chat.run(['--claim-timeout','1']);
 assert.equal(code,0,log);
 assert.match(log,/not summarised: refused: the assistant's gateway is not running/);
 assert.deepEqual(chat.left(),[]);
});

test('an answer that is neither ok nor refused is a failed run',needs,async t=>{
 const chat=home(t,{plan:{answer:'compressed!'}});
 const {code,log}=chat.run();
 assert.equal(code,1);
 assert.match(log,/The summary command answered 'compressed!'/);
});

test('a chat in use is left alone: a message five minutes old, or an open turn lease',needs,async t=>{
 const fresh=home(t,{seeded:{quietMinutes:5}});
 const fiveMinutes=fresh.run();
 for(const line of fiveMinutes.log.trim().split('\n'))console.log('chat-tidy log: '+line);
 assert.equal(fiveMinutes.code,0,fiveMinutes.log);
 assert.match(fiveMinutes.log,/skip: in use \(quiet for less than 30 min\)/);
 assert.deepEqual(fresh.asked(),[],'the assistant was never asked');
 // A turn lease is kept under the lineage root, so it counts for the conversation that continues it.
 const leased=home(t,{seeded:{chain:'root-session-0',lease:'root-session-0'}});
 const open=leased.run();
 assert.equal(open.code,0,open.log);
 assert.match(open.log,/open leases 1/);assert.match(open.log,/skip: a turn is open/);
 assert.deepEqual(leased.asked(),[]);
});

test('a chat that is short, or had no reply since the last summary, is left alone',needs,async t=>{
 const short=home(t,{seeded:{tokens:20000}});
 const small=short.run();
 assert.equal(small.code,0,small.log);
 assert.match(small.log,/skip: below 60000 tokens/);
 assert.deepEqual(short.asked(),[]);
 const summarised=home(t,{seeded:{anchor:false}});
 const again=summarised.run();
 assert.equal(again.code,0,again.log);
 assert.match(again.log,/last prompt unknown tokens/);
 assert.match(again.log,/skip: no reply since the last summary/);
 assert.deepEqual(summarised.asked(),[]);
});

test('a dry run finds the chat and opens nothing',needs,async t=>{
 const chat=home(t,{});
 const {code,log}=chat.run(['--dry-run']);
 assert.equal(code,0,log);
 assert.match(log,/dry run: would summarise chat-session-1 \(4 messages\)/);
 assert.deepEqual(chat.asked(),[]);
});

test('two chats of the owner\'s in the routing table stop it: it could be the wrong one',needs,async t=>{
 const chat=home(t,{});
 const db=new DatabaseSync(path.join(chat.hermes,'state.db'));
 db.prepare('insert into gateway_routing values (?,?,?)').run(path.join(chat.hermes,'sessions'),'agent:main:telegram:dm:99',JSON.stringify({session_id:OTHER}));
 db.close();
 const {code,log}=chat.run();
 assert.equal(code,1);
 assert.match(log,/Expected one chat of the owner's in the assistant's routing table, found 2\./);
 assert.deepEqual(chat.asked(),[]);
});

test('a chat app connected but no message yet: nothing to tidy up, and no failed run',needs,async t=>{
 // The routine is made the moment a chat app is connected, which on a fresh install is before the
 // first message gives the gateway anything to route.
 const chat=home(t,{});
 const db=new DatabaseSync(path.join(chat.hermes,'state.db'));
 db.exec('delete from gateway_routing');db.close();
 const {code,said,log}=chat.run();
 assert.equal(code,0,'a night with no chat to tidy up is not a failure');
 assert.equal(said,'');
 assert.match(log,/skip: the assistant routes no chat of the owner's yet/);
 assert.deepEqual(chat.asked(),[],'the assistant was never asked');
});

test('the routing table decides which chat app it is, so another one needs no new code',needs,async t=>{
 const chat=home(t,{plan:{delete:1}});
 const db=new DatabaseSync(path.join(chat.hermes,'state.db'));
 db.exec('delete from gateway_routing');
 db.prepare('insert into gateway_routing values (?,?,?)').run(path.join(chat.hermes,'sessions'),'agent:main:signal:dm:7',JSON.stringify({session_id:CHAT}));
 // A group chat and another scope are not the owner's own chat, and are never counted.
 db.prepare('insert into gateway_routing values (?,?,?)').run(path.join(chat.hermes,'sessions'),'agent:main:telegram:group:8',JSON.stringify({session_id:OTHER}));
 db.prepare('insert into gateway_routing values (?,?,?)').run('/somewhere/else/sessions','agent:main:telegram:dm:9',JSON.stringify({session_id:OTHER}));
 db.close();
 const {code,log}=chat.run();
 assert.equal(code,0,log);
 assert.deepEqual(chat.asked(),['agent:main:signal:dm:7 '+CHAT]);
 assert.match(log,/tidied in \d+ s/);
});

test('the assistant\'s own terminal is no chat app: its conversations beside the Telegram chat do not count',needs,async t=>{
 const chat=home(t,{plan:{delete:1}});
 const db=new DatabaseSync(path.join(chat.hermes,'state.db'));
 // How the assistant routes a conversation in its own terminal or desktop app, one key each, in the
 // same scope as the chat app's.
 for(const id of ['local-1','local-2'])db.prepare('insert into gateway_routing values (?,?,?)')
  .run(path.join(chat.hermes,'sessions'),'agent:main:local:dm:'+id,JSON.stringify({session_id:OTHER}));
 db.close();
 const {code,log}=chat.run();
 assert.equal(code,0,log);
 assert.match(log,/chat chat-session-1: /,'the Telegram chat is the one it found');
 assert.deepEqual(chat.asked(),[KEY+' '+CHAT]);
});

test('the routine\'s own script file and the install\'s paths, as the notebook writes them',needs,async t=>{
 const chat=home(t,{});
 const script=fs.readFileSync(path.join(chat.hermes,'scripts',CHAT_TIDY_SCRIPT),'utf8');
 assert.match(script,/main\("chat-tidy"\)/);
 const config=JSON.parse(fs.readFileSync(path.join(chat.hermes,'scripts','godspeed-routines.json'),'utf8'));
 assert.equal(config.home,chat.hermes);assert.equal(config.root,chat.root);
 assert.ok('hermes_python' in config&&'hermes_source' in config);
 // Nothing of the server this was ported from is left in the routine's text.
 const runner=fs.readFileSync(path.join(chat.hermes,'scripts','godspeed_routines.py'),'utf8');
 for(const gone of [/\/root\/godspeed/,/opt\/hermes-src/,/Michael/i])assert.ok(!gone.test(runner),'left over: '+gone);
});
