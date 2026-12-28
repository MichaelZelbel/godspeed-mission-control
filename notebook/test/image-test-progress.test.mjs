import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

// The image's server-test step (docker/full-candidate/test.sh) shows each failure at the moment it is printed, so a test that
// fails and is followed by a hang still names itself. A stand-in for `docker exec` prints a TAP failure and then hangs.
const bash=process.env.GODSPEED_TEST_BASH||'bash',helper=fileURLToPath(new URL('../../docker/full-candidate/test-progress.sh',import.meta.url)).split(path.sep).join('/');
const run=(producer,log,{limitMs})=>new Promise(resolve=>{
 const started=Date.now(),seen=[];
 // stdout is a pipe here, as it is when CI captures the step.
 const child=spawn(bash,['-c','set -o pipefail; . "$1"; fake_docker_exec() { '+producer+' ; }; fake_docker_exec 2>&1 | server_test_progress "$2"','x',helper,log],{stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',chunk=>{for(const line of chunk.toString().split('\n').filter(Boolean))seen.push({line,at:Date.now()-started});});
 const timer=setTimeout(()=>child.kill('SIGKILL'),limitMs);
 child.on('close',code=>{clearTimeout(timer);resolve({code,seen,ended:Date.now()-started});});
});

test('a failure printed before a hang is shown within a second and stays in the evidence log',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-progress-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const log=path.join(dir,'server-tests.log').split(path.sep).join('/');
 // Prints a passing test, a failing one, then hangs; the surrounding timeout (short, test-only) ends it at 4 s.
 const result=await run("timeout 4 sh -c \"echo 'ok 1 - fine'; echo 'not ok 2 - the early failure'; echo '# a comment'; sleep 30\"",log,{limitMs:15000});
 const failure=result.seen.find(s=>/^not ok 2 - the early failure/.test(s.line));
 assert.ok(failure,'the failing test is shown: '+JSON.stringify(result.seen));
 assert.ok(failure.at<2000,'shown at '+failure.at+' ms, long before the hang ended at '+result.ended+' ms');
 assert.ok(result.ended>=3500,'the producer really did hang until its timeout');
 assert.equal(result.seen.some(s=>/^ok 1/.test(s.line)),false,'passing tests are not shown');
 const kept=fs.readFileSync(log,'utf8');
 assert.match(kept,/ok 1 - fine/);assert.match(kept,/not ok 2 - the early failure/);assert.match(kept,/# a comment/,'the whole output is kept, not just the shown lines');
 assert.notEqual(result.code,0,'a timed-out producer fails the pipeline');
});

test('a clean run shows the summary and exits 0',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-progress-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const log=path.join(dir,'server-tests.log').split(path.sep).join('/');
 const result=await run("echo 'ok 1 - fine'; echo '# tests 1'; echo '# pass 1'; echo '# fail 0'; echo '# cancelled 0'",log,{limitMs:15000});
 assert.deepEqual(result.seen.map(s=>s.line),['# tests 1','# pass 1','# fail 0','# cancelled 0']);
 assert.equal(result.code,0);
});

test('the failure summary of the fallback shows a non-zero cancelled count, the failures and their error lines, from the kept log',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-progress-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const log=path.join(dir,'server-tests.log').split(path.sep).join('/');
 fs.writeFileSync(log,['ok 1 - fine','not ok 2 - test/some.test.mjs','  ---','  error: |-','    expected 1 but got 2','  ...','# tests 3','# pass 1','# fail 1','# cancelled 1',''].join(String.fromCharCode(10)));
 const out=await new Promise(resolve=>{const child=spawn(bash,['-c','. "$1"; server_test_failure_summary "$2"','x',helper,log],{stdio:['ignore','pipe','pipe']});let text='';child.stdout.on('data',c=>{text+=c;});child.on('close',code=>resolve({text,code}));});
 assert.equal(out.code,0);
 for(const line of ['not ok 2 - test/some.test.mjs','# cancelled 1','# fail 1','# tests 3','error: |-','expected 1 but got 2'])assert.ok(out.text.includes(line),line+' in '+JSON.stringify(out.text));
 assert.ok(!out.text.includes('ok 1 - fine'),'passing tests are not repeated');
 // One selector for both stages: the live stage shows exactly what the fallback selects.
 const live=await run("cat "+log,path.join(dir,'copy.log').split(path.sep).join('/'),{limitMs:15000});
 assert.deepEqual(live.seen.map(s=>s.line),['not ok 2 - test/some.test.mjs','# tests 3','# pass 1','# fail 1','# cancelled 1']);
});

// ---- the real invocation, with a stand-in `docker` that runs the command the way the container would
const fakeDocker=(dir,body)=>{
 const bin=path.join(dir,'bin');fs.mkdirSync(bin,{recursive:true});
 // `docker exec ... <name> sh -c "<command>"`: run the command here, with a `node` that is the stand-in for the test run.
 fs.writeFileSync(path.join(bin,'docker'),`#!/bin/sh
set -eu
shift
while [ "$1" = -e ]; do
 case "$2" in TMPDIR=*) export "$2";; esac
 shift 2
done
[ "$1" = -w ] && [ "$2" = /opt/godspeed/kit/notebook ] || {
 echo "Unexpected server test workdir: $*" >&2
 exit 2
}
[ "$3" = godspeed-image-verification ]
shift 3
[ "$1" = sh ]
[ "$(command -v node)" = "$FIXTURE_SHIM_PATH/node" ] || exit 127
exec "$@"
`,{mode:0o755});
 fs.writeFileSync(path.join(bin,'node'),'#!/bin/sh\n'+body,{mode:0o755});
 return bin.split(path.sep).join('/');
};
const fixtureEnv=(dir,bin)=>{
 // A relative PATH entry works even when the absolute temp path contains a colon.
 const shimPath='./'+path.relative(dir,bin).split(path.sep).join('/');
 return {...process.env,BASH_ENV:'',FIXTURE_SHIM_DIR:bin,FIXTURE_SHIM_PATH:shimPath,
  PATH:shimPath+path.delimiter+process.env.PATH};
};
const callRun=(dir,bin,env,{limitMs=30000}={})=>new Promise(resolve=>{
 const started=Date.now(),seen=[],log=path.join(dir,'server-tests.log').split(path.sep).join('/');
 const child=spawn(bash,['-c','set -o pipefail; . "$1"; run_server_tests godspeed-image-verification "$2"','x',helper,log],{
  cwd:dir,stdio:['ignore','pipe','pipe'],
  env:{...fixtureEnv(dir,bin),SERVER_TEST_DOCKER:bin+'/docker',...env},
 });
 child.stdout.on('data',chunk=>{for(const line of chunk.toString().split('\n').filter(Boolean))seen.push({line,at:Date.now()-started});});
 const timer=setTimeout(()=>child.kill('SIGKILL'),limitMs);
 child.on('close',code=>{clearTimeout(timer);resolve({code,seen,ended:Date.now()-started,log});});
});

test('the real server-test call: a failure shown at once, the hang cut at the bound, the whole log kept, a non-zero exit',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-run-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bin=fakeDocker(dir,"echo 'ok 1 - fine'\necho 'not ok 2 - test/hangs.test.mjs'\necho '# a comment'\nsleep 60\n");
 const result=await callRun(dir,bin,{SERVER_TEST_OVERALL_LIMIT:'3',SERVER_TEST_EACH_LIMIT_MS:'1000'});
 const failure=result.seen.find(s=>/^not ok 2 - test\/hangs\.test\.mjs/.test(s.line));
 assert.ok(failure,'the failure is shown: '+JSON.stringify(result.seen));
 assert.ok(failure.at<2000,'shown at '+failure.at+' ms, before the bound');
 assert.ok(result.ended>=2500&&result.ended<10000,'cut at the bound (3 s), took '+result.ended+' ms');
 assert.notEqual(result.code,0,'the call fails');
 const kept=fs.readFileSync(result.log,'utf8');
 for(const text of ['ok 1 - fine','not ok 2 - test/hangs.test.mjs','# a comment'])assert.ok(kept.includes(text),text+' is in the kept log');
});

test('the real server-test helper succeeds and test.sh has no direct runner invocation',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-run-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bin=fakeDocker(dir,`printf '%s\\0' "$@" > runner-argv
echo '# tests 1'
echo '# pass 1'
echo '# fail 0'
echo '# cancelled 0'
`);
 const result=await callRun(dir,bin,{SERVER_TEST_OVERALL_LIMIT:'',SERVER_TEST_EACH_LIMIT_MS:''});
 assert.equal(result.code,0);
 assert.deepEqual(result.seen.map(entry=>entry.line),['# tests 1','# pass 1','# fail 0','# cancelled 0']);
 assert.deepEqual(fs.readFileSync(path.join(dir,'runner-argv'),'utf8').split('\0'),
  ['scripts/run-tests.mjs','--test-reporter=tap','--test-timeout=180000','test/*.test.mjs','']);
 const script=fs.readFileSync(fileURLToPath(new URL('../../docker/full-candidate/test.sh',import.meta.url)),'utf8');
 assert.match(script,/run_server_tests "\$name" "\$evidence\/server-tests\.log" \|\| \{ server_test_failure_summary/);
 assert.ok(!script.includes('run-tests.mjs'),'test.sh holds no second copy of the invocation');
});

// test.sh run whole with stand-ins for docker and node. hermesVersion is what the image's Hermes answers to
// `hermes --version`; the tested release is v9.9.9 here (a hermes-tested.json of the fixture's own).
const verifierRun=(t,hermesVersion)=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-run-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const script=fileURLToPath(new URL('../../docker/full-candidate/test.sh',import.meta.url)).split(path.sep).join('/');
 fs.mkdirSync(path.join(dir,'notebook','bin'),{recursive:true});
 fs.copyFileSync(fileURLToPath(new URL('../bin/godspeed-docker-model.mjs',import.meta.url)),path.join(dir,'notebook','bin','godspeed-docker-model.mjs'));
 fs.mkdirSync(path.join(dir,'notebook','core'),{recursive:true});
 fs.writeFileSync(path.join(dir,'notebook','core','hermes-tested.json'),JSON.stringify({tag:'v9.9.9',commit:'ab'.repeat(20),image:'x'}));
 // Let the pre-server probes finish, then fail the stand-in runner to stop at the real server gate.
 const bin=fakeDocker(dir,`if [ "$1" = -p ]; then
 exec "$FIXTURE_REAL_NODE" "$@"
fi
if [ "$2" = --workspace ]; then
 exec cat > host-model-request
fi
case "$1" in
 scripts/run-tests.mjs) ;;
 *) exit 0 ;;
esac
printf '%s\\0' "$@" > runner-argv
printf '%s' "$TMPDIR" > runner-scratch
echo 'not ok 1 - stand-in server test'
exit 1
`);
 fs.renameSync(path.join(bin,'docker'),path.join(bin,'docker-exec'));
 fs.writeFileSync(path.join(bin,'docker'),`#!/bin/sh
case "$1" in
 run) printf '%s\\0' "$@" > launch-argv ;;
 exec)
  if [ "$3" = ps ]; then
    case " $* " in
      *' -p 1 '*) echo '/usr/local/sbin/tini-static --' ;;
    esac
    exit
  fi
  case "$*" in
   *' node scripts/run-tests.mjs '*)
    printf '%s\\0' "$@" > exec-argv
    exec "$(dirname "$0")/docker-exec" "$@" ;;
   *' sh -c ps '*stat=*' | grep -c "^Z"'*) echo 0 ;;
   *'test-addon-model.mjs --serve') touch model-ready ;;
   *'test -f /tmp/godspeed-addon-model-ready.json') test -f model-ready ;;
   *'process.kill(p.pid,'*) rm model-ready ;;
   *'mc-mail.js setup --check') echo 'Hermes: the mail tool answers' ;;
   *'mc-mail.js connect gmail-imap') echo '  docker exec -it -u hermes godspeed-image-verification connect gmail-imap' ;;
   *' hermes --version') printf '%s\\n' "$FIXTURE_HERMES_VERSION" ;;
  esac ;;
esac
`,{mode:0o755});
 const image='fixture-image';
 const result=spawnSync(bash,['-c',`
  docker() { "$FIXTURE_SHIM_DIR/docker" "$@"; }
  node() { "$FIXTURE_SHIM_DIR/node" "$@"; }
  for shim in docker node; do
   if [ ! -x "$FIXTURE_SHIM_DIR/$shim" ]; then
    echo "Missing verifier stand-in: $shim" >&2
    exit 127
   fi
  done
  . "$1" "$2"
 `,'verifier',script,image],{
  cwd:dir,encoding:'utf8',timeout:15000,
  env:{...fixtureEnv(dir,bin),TMPDIR:dir,SERVER_TEST_DOCKER:'',SERVER_TEST_OVERALL_LIMIT:'',SERVER_TEST_EACH_LIMIT_MS:'',
   FIXTURE_REAL_NODE:process.execPath.split(path.sep).join('/'),FIXTURE_HERMES_VERSION:hermesVersion},
 });
 return {dir,result,image};
};

test('test.sh stops before the server tests when the image does not run the tested Hermes',t=>{
 const {dir,result}=verifierRun(t,'Hermes Agent v0.21.5 (2026.9.24) · upstream f97608f1');
 assert.ifError(result.error);
 assert.equal(result.status,1,result.stdout+result.stderr);
 assert.match(result.stdout,/^This image runs: Hermes Agent v0\.21\.5 /m);
 assert.match(result.stdout,/This image does not run Hermes v9\.9\.9, the release notebook\/core\/hermes-tested\.json names/);
 assert.ok(!fs.existsSync(path.join(dir,'exec-argv')),'the server tests never ran');
 // A version that only starts like the tested one is not it.
 assert.equal(verifierRun(t,'Hermes Agent v9.9.90 (stand-in)').result.status,1);
});

test('test.sh runs server tests at the committed limits with executable scratch and stops on failure',t=>{
 const {dir,result,image}=verifierRun(t,'Hermes Agent v9.9.9 (stand-in) · upstream abababab');
 assert.match(result.stdout,/^The image runs Hermes v9\.9\.9, the release Godspeed was tested with\.$/m,result.stdout+result.stderr);
 assert.ifError(result.error);
 assert.equal(result.status,1,result.stdout+result.stderr);
 assert.equal(result.stdout.match(/^not ok 1 - stand-in server test$/gm)?.length,2,result.stdout);
 assert.ok(fs.statSync(path.join(dir,'host-model-request')).size>0,'the host-model stand-in reads the request');
 assert.ok(!fs.existsSync(path.join(dir,'docker','full-candidate','evidence','prompt-archive.log')),
  'a failed server run stops verification before the archive check');
 const readArgs=file=>fs.readFileSync(path.join(dir,file),'utf8').split('\0').slice(0,-1);
 const [operation,...launch]=readArgs('launch-argv');
 assert.equal(operation,'run');
 const {values,tokens}=parseArgs({
  args:launch,allowPositionals:true,tokens:true,
  options:{
   detach:{type:'boolean',short:'d'},
   name:{type:'string'},network:{type:'string'},memory:{type:'string'},cpus:{type:'string'},
   label:{type:'string',multiple:true},mount:{type:'string'},tmpfs:{type:'string',multiple:true},
   env:{type:'string',short:'e',multiple:true},
  },
 });
 const boundary=tokens.find(token=>token.kind==='positional');
 assert.deepEqual(launch.slice(boundary?.index??launch.length),[image],'the fixture image is the only argument after Docker launch options');
 assert.equal(values.cpus,'2','the server launch is limited to 2 CPUs');
 assert.equal(values.memory,'3g','the server launch is limited to 3 GiB, 2 of them for the test folders');
 const exec=readArgs('exec-argv');
 assert.deepEqual(exec.slice(-6,-1),['-w','/opt/godspeed/kit/notebook',values.name,'sh','-c'],
  'the runner uses the notebook workdir in the launched container');
 const scratch=fs.readFileSync(path.join(dir,'runner-scratch'),'utf8');
 assert.match(scratch,/^\/tmp\/[^\s]+$/,'the runner gets a scratch path under /tmp');
 const mounts=values.tmpfs??[];
 assert.deepEqual(mounts.filter(mount=>mount.split(':',1)[0]===scratch),[scratch+':rw,exec,size=2g,mode=1777'],
  'the server launch mounts bounded executable scratch at the runner TMPDIR');
 assert.match(exec.at(-1),/^timeout 1800 node /,'the overall limit defaults to 1800 seconds');
 assert.deepEqual(readArgs('runner-argv'),['scripts/run-tests.mjs','--test-reporter=tap','--test-timeout=180000','test/*.test.mjs']);
});

test('a run that fails before any test result (docker exec: the container is not running) shows the last lines of its output and exits non-zero; a normal run stays TAP-only',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-run-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bin=path.join(dir,'bin');fs.mkdirSync(bin,{recursive:true});
 const lines=Array.from({length:60},(_,i)=>'docker noise line '+(i+1));
 fs.writeFileSync(path.join(bin,'docker'),'#!/bin/sh\n'+lines.map(l=>"echo '"+l+"' >&2").join('\n')+"\necho 'Error response from daemon: container godspeed-image-verification is not running' >&2\nexit 1\n",{mode:0o755});
 const log=path.join(dir,'server-tests.log').split(path.sep).join('/');
 const step=(script)=>new Promise(resolve=>{
  const child=spawn(bash,['-c','set -o pipefail; . "$1"; '+script,'x',helper,log],{stdio:['ignore','pipe','pipe'],env:{...process.env,SERVER_TEST_DOCKER:path.join(bin,'docker').split(path.sep).join('/')}});
  let out='';child.stdout.on('data',c=>{out+=c;});child.on('close',code=>resolve({out,code}));
 });
 // What test.sh does: run, and on failure show the summary and exit non-zero.
 const failed=await step('run_server_tests c "$2" || { server_test_failure_summary "$2"; exit 1; }');
 assert.equal(failed.code,1);
 assert.ok(failed.out.includes('Error response from daemon: container godspeed-image-verification is not running'),'the reason is shown: '+failed.out);
 assert.ok(failed.out.includes('docker noise line 60')&&failed.out.includes('docker noise line 22\n'),'the last 40 lines are shown');
 assert.ok(!failed.out.includes('docker noise line 20\n')&&!failed.out.includes('docker noise line 1\n'),'and no more than the last 40 lines');
 // The live stage alone prints nothing for such output.
 const live=await step('run_server_tests c "$2"');
 assert.notEqual(live.code,0);assert.equal(live.out,'','a normal run is TAP-only: docker\'s own lines are not echoed');
 // An empty or missing kept log still says something.
 const empty=await step('server_test_failure_summary "$2.missing"');
 assert.match(empty.out,/no output was kept/);
});

test('the real runner on one tiny test, through the real progress stage, shows its summary and exits 0, also when Node thinks it is on a terminal',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-image-real-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 // The container's notebook folder in miniature: the real runner script and one tiny passing test.
 fs.mkdirSync(path.join(dir,'scripts'));fs.mkdirSync(path.join(dir,'test'));fs.mkdirSync(path.join(dir,'bin'));
 fs.copyFileSync(fileURLToPath(new URL('../scripts/run-tests.mjs',import.meta.url)),path.join(dir,'scripts','run-tests.mjs'));
 fs.writeFileSync(path.join(dir,'test','tiny.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';test('tiny',()=>{assert.equal(1,1);});\n");
 fs.writeFileSync(path.join(dir,'bin','docker'),'#!/bin/sh\nshift\nwhile [ "$1" != sh ]; do shift; done\nshift\nexec sh "$@"\n',{mode:0o755});
 const slash=value=>value.split(path.sep).join('/'),log=slash(path.join(dir,'server-tests.log'));
 const command='cd '+slash(dir)+' && set -o pipefail && . '+helper+' && run_server_tests godspeed-image-verification '+log;
 const env={...process.env,SERVER_TEST_DOCKER:slash(path.join(dir,'bin','docker'))};
 const piped=spawnSync(bash,['-c',command],{encoding:'utf8',env});
 assert.equal(piped.status,0,piped.stdout+piped.stderr);
 for(const line of ['# tests 1','# pass 1','# fail 0'])assert.ok(piped.stdout.includes(line),line+' in '+piped.stdout);
 assert.match(fs.readFileSync(log,'utf8'),/^ok 1 - /m,'the whole TAP output is kept');
 // The same with a pseudo-terminal as the test run's stdout (what `docker exec -t` gives), where Node's default reporter is spec:
 // only the named TAP reporter keeps the summary lines. util-linux `script` makes the terminal.
 const hasScript=spawnSync('script',['--version'],{encoding:'utf8'}).status===0;
 if(hasScript){
  fs.writeFileSync(path.join(dir,'bin','docker-tty'),['#!/bin/sh','shift','while [ "$1" != sh ]; do shift; done','shift','exec script -qefc "$2" /dev/null',''].join(String.fromCharCode(10)),{mode:0o755});
  const tty=spawnSync(bash,['-c',command],{encoding:'utf8',env:{...env,SERVER_TEST_DOCKER:slash(path.join(dir,'bin','docker-tty'))}});
  assert.equal(tty.status,0,tty.stdout+tty.stderr);
  for(const line of ['# tests 1','# pass 1','# fail 0'])assert.ok(tty.stdout.includes(line),line+' on a terminal in '+tty.stdout);
 }
});
