#!/usr/bin/env node
// A pull request does not pay again for an AI scenario that already passed on an earlier head of the
// same pull request, when the pull request's own change to what picked that scenario is the same.
//
// Why: the scenarios that use the paid AI key (the test key has a monthly cap) are picked on a pull
// request by the files they own, and the picking is redone on every push. A pull request that is kept
// up to date by merging main into it (Cole Medin's archon-loop does that on every lap) therefore
// reran the same unchanged scenario change over and over: 43 to 50 times on one pull request.
//
// The rule: for each picked scenario that uses the AI key, take the pull request's own diff of the whole
// change (see ownChangePaths) (merge-base with the base branch to head). When an earlier head of
// this pull request has the scenario's job concluded `success` in its scenarios run, and its own
// diff of the same files has the same patch id, the scenario is left out of `picked`, and the step
// summary says "passed on <sha>, own change unchanged since". Anything else (no earlier pass, only a
// failed, skipped or cancelled one, a different own diff, a commit that cannot be fetched, any error)
// leaves the scenario in `picked`, so it runs as before. Nothing is reused outside a pull request or a candidate's run (below).
//
// A candidate (a hand-started run whose `stage` is candidate/<version>, started on that tag) is the one run that
// pays for the AI: its key is capped, and the account must still have something left when a version is about
// to be released. There the rule is the same in spirit and simpler: an AI scenario whose job already ended
// `success` in an earlier run (or an earlier attempt of this same run) titled "scenarios <stage>", on that tag
// and the same head commit, is not run again, whether the repeat names it in `only`, asks for `all` or is a
// plain second start. A job that failed, was cancelled, was skipped or never ran runs. Any doubt (a run or a
// job list that cannot be read, a run that is not on the tag, another commit) keeps the job in. Only the
// scenarios that use the AI key are ever left out; every other job runs as often as before.
//
// What a scenario judges is not touched here: only whether a repeat of it runs.
//
// Called by the `stage` job (.github/workflows/scenarios.yml, step "Leave out what already passed");
// prints `picked=<list>` on stdout for $GITHUB_OUTPUT. Tests: scenarios/test-reuse-earlier-pass.mjs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The jobs of the workflow: id, display name (what GitHub's jobs API calls it), and whether the job
// holds the scenario AI key. Read from the workflow file itself, so a new AI scenario is covered
// without touching this file.
export function workflowJobs(text) {
  const clean = text.replace(/\r\n/g, '\n');
  const start = clean.indexOf('\njobs:\n');
  const body = start < 0 ? '' : clean.slice(start);
  const headers = [...body.matchAll(/^ {2}([a-z0-9-]+):\n/gm)];
  return headers.map((header, index) => {
    const jobBody = body.slice(header.index, headers[index + 1]?.index);
    const name = jobBody.match(/^ {4}name: (.+)$/m)?.[1].trim();
    return { id: header[1], name: name ?? header[1], usesAi: /^ +GODSPEED_SCENARIO_AI_KEY:/m.test(jobBody) };
  });
}

// What counts as "the pull request's own change": all of it, every file of the diff from the merge base
// with the base branch to the head (no pathspec). A scenario runs the pull request's whole tree (the
// image and the stage are built from the head), so a later push that only touches product code must run
// it again; a merge of main in changes none of the pull request's own diff (the merge base moves with
// main). One case stays open on purpose: main's own change to scenarios/ that a merge brings in changes
// the script that runs without changing the pull request's own diff; the night proves main as a whole.
export function ownChangePaths() {
  return [];
}

// The decision, with everything it needs handed in so a test can drive it without GitHub.
//   picked: ',a,b,'  ai: Set of job ids using the AI key  files(job): the paths the comparison covers
//   passes(job): shas of earlier heads of this pull request where the job concluded success, newest first
//   ownId(sha, files): the patch id of the pull request's own diff of files at sha (throws when unknown)
// Returns { picked, reused: [{job, sha}], runs: [{job, why}] }.
export function decide({ picked, ai, files, passes, ownId }) {
  const jobs = picked.split(',').filter(Boolean);
  const reused = [];
  const runs = [];
  const keep = [];
  for (const job of jobs) {
    if (!ai.has(job)) { keep.push(job); continue; }
    const earlier = passes(job);
    if (earlier.length === 0) { keep.push(job); runs.push({ job, why: 'no earlier pass on this pull request' }); continue; }
    let now;
    try { now = ownId('head', files(job)); } catch { now = null; }
    if (!now) { keep.push(job); runs.push({ job, why: 'its own change could not be read' }); continue; }
    let found = null;
    for (const sha of earlier) {
      let then = null;
      try { then = ownId(sha, files(job)); } catch { then = null; }
      if (then && then === now) { found = sha; break; }
    }
    if (found) reused.push({ job, sha: found });
    else { keep.push(job); runs.push({ job, why: 'its own change differs from every earlier pass' }); }
  }
  return { picked: keep.length ? `,${keep.join(',')},` : ',', reused, runs };
}

// The candidate decision, with everything it needs handed in so a test can drive it without GitHub.
//   picked: ',a,b,' or 'all'   universe: the ids 'all' stands for   ai: Set of job ids using the AI key
//   passedIn(job): where the job already ended success on this tag and commit (a link or run number), or null
// Returns { picked, reused: [{job, where}], runs: [{job, why}] }. A pick that leaves nothing out is returned as it was.
export function decideCandidate({ picked, universe, ai, passedIn }) {
  const all = picked === 'all';
  const jobs = all ? universe : picked.split(',').filter(Boolean);
  const reused = [];
  const runs = [];
  const keep = [];
  for (const job of jobs) {
    if (!ai.has(job)) { keep.push(job); continue; }
    let where = null;
    try { where = passedIn(job); } catch { where = null; }
    if (where) reused.push({ job, where });
    else { keep.push(job); runs.push({ job, why: 'it has not passed on this tag and commit yet' }); }
  }
  if (!reused.length) return { picked, reused, runs };
  return { picked: keep.length ? `,${keep.join(',')},` : ',', reused, runs };
}

// The id of the pull request's own diff `git diff <mergeBase> <sha>` (limited to <files> when some are given): a hash of the diff with
// its `index` lines and the line numbers of its hunk headers taken out, every other character kept
// (whitespace too), so a merge of main that only moves the lines around a change does not look like a
// different change, and an edit of a single space does. A doubt makes the ids differ, which runs the scenario.
export function patchId(cwd, mergeBase, sha, files) {
  const diff = execFileSync('git', ['diff', '--no-ext-diff', '--no-color', mergeBase, sha, ...(files.length ? ['--', ...files] : [])], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (diff.trim() === '') throw new Error('empty own diff');
  const normal = diff.split('\n').filter((line) => !line.startsWith('index ')).map((line) => line.replace(/^@@ -[\d,]+ \+[\d,]+ @@/, '@@')).join('\n');
  return createHash('sha256').update(normal).digest('hex');
}

// The GitHub command line. The tests stand a node script in for it (REUSE_GH_STUB) so they run anywhere.
const gh = (args) => (process.env.REUSE_GH_STUB
  ? execFileSync(process.execPath, [process.env.REUSE_GH_STUB, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  : execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const ghJson = (args) => JSON.parse(gh(args));

// Every job of one run, every attempt of it (filter=all), page by page.
function allJobs(repo, runId) {
  const jobs = [];
  for (let page = 1; page <= 10; page++) {
    const list = ghJson(['api', '--method', 'GET', `repos/${repo}/actions/runs/${runId}/jobs`, '-f', 'filter=all', '-f', 'per_page=100', '-f', `page=${page}`]).jobs;
    jobs.push(...list);
    if (list.length < 100) return jobs;
  }
  throw new Error('too many jobs to read');
}

// The jobs of a candidate's workflow that are no scenario of their own ('all' stands for the rest).
const NOT_SCENARIOS = new Set(['stage', 'verdict', 'pr-image']);

function candidateMain(env, original, out, say) {
  try {
    const stage = env.STAGE_INPUT;
    if (!/^candidate\/[A-Za-z0-9._-]+$/.test(stage)) throw new Error('the stage is no candidate tag');
    // Only a run started on the candidate's own tag proves that tag's own commit; any other start keeps everything.
    if (env.GITHUB_REF_NAME !== stage) throw new Error('the run was not started on the tag it proves');
    const repo = env.GITHUB_REPOSITORY;
    const sha = env.GITHUB_SHA;
    if (!/^[0-9a-f]{40}$/.test(sha || '')) throw new Error('no head commit');
    const workflowPath = env.WORKFLOW_FILE || '.github/workflows/scenarios.yml';
    const jobs = workflowJobs(readFileSync(workflowPath, 'utf8'));
    const ai = new Set(jobs.filter((job) => job.usesAi).map((job) => job.id));
    const nameOf = new Map(jobs.map((job) => [job.id, job.name]));
    const universe = jobs.map((job) => job.id).filter((id) => !NOT_SCENARIOS.has(id) && (id !== 'mac-install' || env.MAC === 'true'));
    const title = `scenarios ${stage}`;
    const runs = ghJson(['api', '--method', 'GET', `repos/${repo}/actions/workflows/scenarios.yml/runs`, '-f', 'event=workflow_dispatch', '-f', `branch=${stage}`, '-f', 'per_page=100'])
      .workflow_runs
      .filter((run) => run.path === '.github/workflows/scenarios.yml' && run.display_title === title && run.head_branch === stage && run.head_sha === sha)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 30);
    const passed = new Map(); // job id -> where it passed, newest run first
    for (const run of runs) {
      let list;
      try { list = allJobs(repo, run.id); } catch { continue; } // a run that cannot be read counts for nothing
      for (const [id, name] of nameOf) {
        if (!ai.has(id) || passed.has(id)) continue;
        if (list.some((job) => job.name === name && job.conclusion === 'success')) passed.set(id, run.html_url || `run ${run.id}`);
      }
    }
    const result = decideCandidate({ picked: original, universe, ai, passedIn: (job) => passed.get(job) ?? null });
    for (const { job, where } of result.reused) say(`${job}: passed already on this tag and commit (${where}), not run again`);
    if (result.reused.length && result.picked === ',') say('Nothing is left to run: every scenario asked for has already passed on this tag and commit.');
    out(result.picked);
  } catch (error) {
    say(`Nothing is left out (${String(error.message).split('\n')[0]}); every picked scenario runs.`);
    out(original);
  }
}

function main() {
  const env = process.env;
  const original = env.PICKED ?? ',';
  const out = (picked) => process.stdout.write(`picked=${picked}\n`);
  const say = (line) => {
    console.error(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  // Only a pull request and a candidate's run leave anything out: the night and every other run run everything.
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && /^candidate\//.test(env.STAGE_INPUT || '')) return candidateMain(env, original, out, say);
  if (env.GITHUB_EVENT_NAME !== 'pull_request') return out(original);
  try {
    const repo = env.GITHUB_REPOSITORY;
    const pr = env.PR;
    const head = env.PROOF_SHA;
    const base = env.BASE_REF || 'main';
    const cwd = env.GITHUB_WORKSPACE || process.cwd();
    const workflowPath = env.WORKFLOW_FILE || '.github/workflows/scenarios.yml';
    const jobs = workflowJobs(readFileSync(workflowPath, 'utf8'));
    const ai = new Set(jobs.filter((job) => job.usesAi).map((job) => job.id));
    const nameOf = new Map(jobs.map((job) => [job.id, job.name]));
    const files = () => ownChangePaths();

    // Earlier heads of this pull request whose scenarios run finished with each job's conclusion.
    const runs = ghJson(['api', '--method', 'GET', `repos/${repo}/actions/workflows/scenarios.yml/runs`, '-f', 'event=pull_request', '-f', `branch=${env.HEAD_REF}`, '-f', 'per_page=100'])
      .workflow_runs
      .filter((run) => run.path === '.github/workflows/scenarios.yml' && String(run.id) !== String(env.GITHUB_RUN_ID)
        && (run.pull_requests ?? []).some((p) => String(p.number) === String(pr)))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 10); // the newest few are enough for a pull request kept up to date by merging main in
    const passedBy = new Map(); // job id -> shas, newest first
    for (const run of runs) {
      const list = ghJson(['api', '--method', 'GET', `repos/${repo}/actions/runs/${run.id}/jobs`, '-f', 'filter=latest', '-f', 'per_page=100']).jobs;
      for (const [id, name] of nameOf) {
        if (!ai.has(id)) continue;
        if (list.some((job) => job.name === name && job.conclusion === 'success')) {
          const shas = passedBy.get(id) ?? [];
          if (!shas.includes(run.head_sha) && shas.length < 5) shas.push(run.head_sha);
          passedBy.set(id, shas);
        }
      }
    }

    const fetched = new Set();
    const ids = new Map();
    const ownId = (which, list) => {
      const sha = which === 'head' ? head : which;
      const key = `${sha}|${list.join(',')}`;
      if (ids.has(key)) return ids.get(key);
      const mergeBase = gh(['api', `repos/${repo}/compare/${base}...${sha}`, '--jq', '.merge_base_commit.sha']).trim();
      if (!/^[0-9a-f]{40}$/.test(mergeBase)) throw new Error('no merge base');
      for (const commit of [mergeBase, sha]) {
        if (fetched.has(commit)) continue;
        try { execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd, stdio: 'ignore' }); } catch {
          execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', commit], { cwd, stdio: 'ignore' });
        }
        fetched.add(commit);
      }
      const id = patchId(cwd, mergeBase, sha, list);
      ids.set(key, id);
      return id;
    };

    const result = decide({ picked: original, ai, files, passes: (job) => passedBy.get(job) ?? [], ownId });
    for (const { job, sha } of result.reused) say(`${job}: passed on ${sha.slice(0, 7)}, own change unchanged since (not run again)`);
    for (const { job, why } of result.runs) say(`${job}: runs, ${why}`);
    out(result.picked);
  } catch (error) {
    // Anything unexpected: run everything that was picked, exactly as before.
    say(`Nothing is reused (${String(error.message).split('\n')[0]}); every picked scenario runs.`);
    out(original);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
