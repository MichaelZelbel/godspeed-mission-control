import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';

// notebook/core/hermes-tested.json names the Hermes release this Godspeed was tested with. Every
// way a new Hermes gets onto a machine takes its version from that one file: the two server
// scripts and the Mac/Linux computer install pass its commit to Hermes' own installer, and the
// Docker server is built on its image. These tests fail when one of them stops doing so, or when
// the Dockerfile's image and the file disagree.
const repo=fileURLToPath(new URL('../..',import.meta.url)).replace(/[\\/]$/,'');
const read=rel=>fs.readFileSync(path.join(repo,rel),'utf8');
const tested=JSON.parse(read('notebook/core/hermes-tested.json'));
const bash=process.env.GODSPEED_TEST_BASH||'bash';
const bashOptions={skip:process.platform==='win32'&&!process.env.GODSPEED_TEST_BASH&&'set GODSPEED_TEST_BASH to a bash'};
const HEX40=/^[0-9a-f]{40}$/;

test('the tested-version file names a release by tag, full commit and multi-platform image digest',()=>{
  assert.deepEqual(Object.keys(tested),['tag','commit','image']);
  assert.match(tested.tag,/^v\d+\.\d+\.\d+$/);
  assert.match(tested.commit,HEX40);
  assert.match(tested.image,/^nousresearch\/hermes-agent:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  assert.equal(tested.image.split('@')[0].split(':')[1],tested.tag,'the image tag is the release tag');
});

test('the rollback execution fixture comes from the tested Hermes commit',()=>{
  const header=read('scenarios/hermes-update-rollback-executions.sql').split('\n',1)[0];
  assert.equal(header,`-- SQLite dump from Hermes cron/executions.py at ${tested.commit}.`,
    'regenerate with python3 scenarios/hermes-update-rollback-generate.py');
});

test('the Docker server is built on the image the tested-version file names',()=>{
  const line=read('docker/Dockerfile').split('\n').find(l=>l.startsWith('ARG HERMES_IMAGE='));
  assert.ok(line,'the Dockerfile has an ARG HERMES_IMAGE= line');
  assert.equal(line.slice('ARG HERMES_IMAGE='.length).trim(),tested.image);
});

// The server Godspeed ships (stage.json's server image) is built from docker/full-candidate/Dockerfile
// on top of a published image of docker/Dockerfile, named by digest, so it does not follow
// HERMES_IMAGE by itself: until 9 December 2026 it stayed on a base with Hermes 0.21.5 after
// docker/Dockerfile had moved to 1.0. The line above its FROM says which Hermes that base was built
// on; a change to the tested Hermes fails here until that base is moved too. (The image job proves it
// with the built image's own `hermes --version`, in docker/full-candidate/test.sh.)
test('the shipped server image is built on a base of the tested Hermes',()=>{
  const lines=read('docker/full-candidate/Dockerfile').split('\n');
  const at=lines.findIndex(l=>l.startsWith('# Hermes in this base: '));
  assert.ok(at>=0,'docker/full-candidate/Dockerfile names the Hermes its base was built on');
  assert.equal(lines[at].slice('# Hermes in this base: '.length).trim(),tested.image);
  assert.match(lines[at+1],/^FROM ghcr\.io\/michaelzelbel\/godspeed-mission-control@sha256:[0-9a-f]{64}$/,'the next line is the base, by digest');
});

test('the shipped server image\'s check asks its Hermes for the tested release',()=>{
  const source=read('docker/full-candidate/test.sh');
  assert.match(source,/require\("\.\/notebook\/core\/hermes-tested\.json"\)\.tag/);
  assert.match(source,/docker exec -u hermes "\$name" timeout \d+ hermes --version/);
});

// Every line that runs Hermes' own installer, in every script that does.
const hermesInstallers=['server/install.sh','server/install-hermes.sh'];
test('both server scripts run Hermes\' installer with the commit from the tested-version file, and nothing without it',()=>{
  for(const file of hermesInstallers){
    const runs=read(file).split('\n').filter(l=>!/^\s*#/.test(l)&&l.includes('hermes-agent.nousresearch.com/install.sh'));
    assert.ok(runs.length>0,file+' runs Hermes\' installer');
    for(const l of runs)assert.match(l,/\| bash -s -- --commit "?\$(\{)?HERMES_COMMIT/,file+': '+l.trim());
    const source=read(file);
    assert.match(source,/notebook\/core\/hermes-tested\.json/,file+' reads the tested-version file');
    assert.doesNotMatch(source,new RegExp(tested.commit),file+' does not copy the commit');
  }
});

test('server/install-hermes.sh loads kit-bootstrap v2.21, in which root never starts Hermes and a silent download ends',()=>{
  assert.match(read('server/install-hermes.sh'),/kit-bootstrap\/v2\.21\/lib\.sh/);
});

test('the Mac and Linux computer installs export KB_HERMES_COMMIT from the tested-version file',()=>{
  for(const file of ['install-godspeed.sh','install-godspeed-dev.sh']){
    const source=read(file);
    assert.match(source,/notebook\/core\/hermes-tested\.json/,file);
    assert.match(source,/^ *export KB_HERMES_COMMIT$/m,file);
    // Its own Hermes install line, before the shared installer, so a stage that still names an older
    // kit-bootstrap (one that ignores KB_HERMES_COMMIT) is pinned all the same.
    const run=source.split('\n').filter(l=>!/^\s*#/.test(l)&&l.includes('hermes-agent.nousresearch.com/install.sh'));
    assert.equal(run.length,1,file);
    assert.match(run[0],/bash -s -- --non-interactive --commit "\$KB_HERMES_COMMIT"/,file);
    assert.ok(source.indexOf(run[0])<source.indexOf('bash -c "$SCRIPT"'),file+': Hermes is installed before the shared installer runs');
    // Hermes' installer stops without Git, and the shared installer that adds Git runs later, so a
    // fresh Ubuntu desktop gets Git first, and a computer still without it stops with a sentence.
    const git=source.indexOf('apt-get install -y git');
    assert.ok(git>0&&git<source.indexOf(run[0]),file+': Git is installed before Hermes');
    assert.match(source,/command -v git >\/dev\/null 2>&1 \|\| [^\n]*Hermes needs Git/,file);
    assert.doesNotMatch(source,/C compiler/,file+': the failure says what Hermes\' installer said, not a guess');
    assert.doesNotMatch(source,new RegExp(tested.commit),file+' does not copy the commit');
  }
});

test('every kit-bootstrap pin that runs on a Mac, Linux or server is the same commit',()=>{
  const pin='42c25fa5019a1e37ee518be89b511cf06f1bcf92';
  const pins={
    'server/install.sh':/^KB_PIN="([0-9a-f]{40})"$/m,
    'server/open-the-door.sh':/^KB_PIN="([0-9a-f]{40})"$/m,
    '.github/workflows/windows-setup.yml':/^\s*KIT_BOOTSTRAP_COMMIT:\s*([0-9a-f]{40})/m,
    'install-godspeed-dev.sh':/kit-bootstrap\/([0-9a-f]{40})\/setup-godspeed\.sh/,
  };
  for(const [file,pattern] of Object.entries(pins)){
    // .github/ is not shipped in the server image, which runs these tests inside itself; a checkout (as in required) has it.
    if(!fs.existsSync(path.join(repo,file)) && file.startsWith(".github/"))continue;
    const found=read(file).match(pattern);
    assert.ok(found,file+' names a kit-bootstrap commit');
    assert.equal(found[1],pin,file);
  }
  // The Docker image has no pin of its own: it reads install.sh's KB_PIN line.
  assert.match(read('docker/Dockerfile'),/sed -n 's\/\^KB_PIN=/);
});

test('the setup guides show the pinned Hermes install line',()=>{
  const line='curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --commit '+tested.commit;
  assert.ok(read('server/setup.md').includes(line),'server/setup.md');
  assert.ok(read('server/steps/build-the-server.md').includes(line),'server/steps/build-the-server.md');
});

test('server/install.sh reads the commit out of the tested-version file, from the kit or the public stage',bashOptions,()=>{
  const source=read('server/install.sh');
  const start=source.indexOf('hermes_tested_commit() {'),end=source.indexOf('\n}\n',start);
  assert.ok(start>0&&end>start,'the function is in the script');
  const fn=source.slice(start,end+3);
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP||process.env.TMPDIR||'/tmp'),'hermes-pin-'));
  const kit=path.join(dir,'kit','notebook','core');fs.mkdirSync(kit,{recursive:true});
  fs.writeFileSync(path.join(kit,'hermes-tested.json'),JSON.stringify({tag:'v9.9.9',commit:'ab'.repeat(20),image:'x'}));
  const run=(env)=>spawnSync(bash,['-c',fn+'\nhermes_tested_commit'],{encoding:'utf8',env:{...process.env,...env}});
  const fromKit=run({KB_KIT_DIR:path.join(dir,'kit').replaceAll('\\','/'),HERMES_TESTED_URL:'file:///nowhere'});
  assert.equal(fromKit.stdout.trim(),'ab'.repeat(20),fromKit.stderr);
  // No kit and nothing to fetch: it prints nothing, so the caller stops instead of installing unpinned.
  const nothing=run({KB_KIT_DIR:'',HERMES_TESTED_URL:'file:///nowhere'});
  assert.equal(nothing.stdout.trim(),'');
  // A value that is not a full commit is never passed on.
  fs.writeFileSync(path.join(kit,'hermes-tested.json'),JSON.stringify({tag:'v9.9.9',commit:'abc',image:'x'}));
  assert.equal(run({KB_KIT_DIR:path.join(dir,'kit').replaceAll('\\','/'),HERMES_TESTED_URL:'file:///nowhere'}).stdout.trim(),'');
});
