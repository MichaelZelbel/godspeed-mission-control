#!/usr/bin/env node
// The night's report: one issue per failure that actually ran, closed again the first night it passes.
//
// Run by the scenarios workflow after a scheduled run (process.md section 5: a nightly job failing
// for a week without telling anyone is a fault). A failed shared stage gets one issue for that
// prerequisite; its skipped scenarios get none. For every scenario when the stage succeeded:
//   - failure: no open issue "Nightly scenario failed: <name>": open one, labelled
//     bug, scenario-failure, and archon-triage. One is open already: add the night to it as a comment.
//   - success, with such an issue open: say so in a comment with the run link, and close it.
// A scenario that stopped because the tests' own AI account answers nothing (a used-up limit, no credit,
// a refused key) says nothing about the product, so all of those share ONE issue (AI_TITLE), closed by
// the first run without one. From 24 to 27 December 2026 the account's monthly limit was used up, and
// one empty account opened 23 "Nightly scenario failed" and "Weekly test failed" issues.
// One run never opens more than one issue per scenario. Node built-ins only; GitHub's REST API with
// the workflow's token.
//
// The week (WEEKLY=true, the full run dispatched once a week) files "Weekly test failed: <name>" with
// the labels bug, scenario-failure and weekly-test, and closes it the first week it passes. For a job that
// scenario-gate.tsv marks weekly (it no longer runs at night) a weekly pass also closes the night's older
// issue; a release-gate job's night issue is the night's to close. PICKED (the jobs the run picked; "all" or empty means every job) leaves
// out the jobs the run did not pick, which end skipped and are no failure.
//
// Environment: RESULTS ("name=result name=result ..."), STAGE (the stage job's result, optional),
// CANDIDATE_ONLY (names of jobs that do not run at night, left out), or instead SCENARIO_VERDICTS (the
// collector's "PASS|FAIL <name>: ..." lines, which give both each scenario's result and the exact
// line its issue quotes; set but holding none is an error). When neither status input is supplied,
// the scheduled workflow's exact invocation discovers conclusions from the run's jobs. Also needs
// GITHUB_TOKEN, GITHUB_REPOSITORY,
// GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_API_URL, NIGHT (default: today, UTC),
// WORKFLOW_FILE (default .github/workflows/scenarios.yml, where the jobs' display names are read),
// GITHUB_EVENT_NAME, GITHUB_SHA and PROOF_SHA (optional) tell a night that proved an older commit.
// GATE_FILE (default scenario-gate.tsv beside this script, where the weekly jobs are read).
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LABEL = 'scenario-failure';
const LAST_LINES = 25;
const WEEKLY_LABEL = 'weekly-test';
const titleOf = (name) => `Nightly scenario failed: ${name}`;
const STAGE_TITLE = 'Nightly shared stage failed: stage';
// The weekly full run (every scenario, once a week) files ordinary bugs: never `priority`, and not
// `archon-triage`, which is what puts the night's failures at the front of the factory's order.
const weeklyTitleOf = (name) => `Weekly test failed: ${name}`;
const WEEKLY_STAGE_TITLE = 'Weekly shared stage failed: stage';
const AI_TITLE = "The scenarios' own AI account does not answer";
// What Settings says for a limit, no credit and a refused key (notebook/core/no-ai.mjs AI_REQUEST_LIMITED,
// CONNECT_NO_CREDIT, KEY_REFUSED), behind the scenarios' own "refused the model"; the test keeps them equal.
const AI_ACCOUNT = /refused the model .*(?:turned the request away for now|has no credit left|did not accept this key)/;
const GATE_FILE = fileURLToPath(new URL('./scenario-gate.tsv', import.meta.url));

// The jobs scenario-gate.tsv marks weekly ("<job> TAB <release|weekly>" rows; # starts a comment).
export function weeklyJobs(text) {
  const weekly = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [id, group] = line.split('\t').map((x) => (x || '').trim());
    if (id && group === 'weekly') weekly.add(id);
  }
  return weekly;
}

// job id -> display name, from the workflow file's own text.
export function jobNames(text) {
  const names = {};
  let inJobs = false;
  let id = null;
  for (const line of text.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (!inJobs) continue;
    if (/^\S/.test(line) && !/^#/.test(line)) break;
    let m = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (m) { id = m[1]; continue; }
    m = line.match(/^ {4}name:\s*(.+?)\s*$/);
    if (m && id) names[id] = m[1].replace(/^(['"])(.*)\1$/, '$2');
  }
  return names;
}

export function parseResults(results, skip = '') {
  const skipped = new Set(skip.split(/\s+/).filter(Boolean));
  const out = new Map(); // a name twice is still one scenario
  for (const pair of (results || '').split(/\s+/).filter(Boolean)) {
    const i = pair.indexOf('=');
    const name = i < 0 ? pair : pair.slice(0, i);
    const result = i < 0 ? '' : pair.slice(i + 1);
    if (skipped.has(name) || out.has(name)) continue;
    out.set(name, result);
  }
  return out;
}

export function verdictLines(text) {
  const lines = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^(PASS|FAIL) ([A-Za-z0-9_-]+): .+$/);
    if (match && !lines.has(match[2])) lines.set(match[2], line);
  }
  return lines;
}

// A scenario's own last FAIL line, out of a whole job log. The log's last lines are GitHub's clean-up.
export const failLine = (log, name) =>
  lastLines(log, Infinity).split('\n').filter((l) => l.startsWith(`FAIL ${name}: `)).pop() || '';

export const lastLines = (log, n = LAST_LINES) =>
  String(log)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').trimEnd())
    .filter((l) => l.trim())
    .slice(-n)
    .join('\n');

// The commit the night proved, when it is not known to be the one the run started from. The night
// (scenarios/night-proof.sh) may prove an older main commit than GITHUB_SHA; its stage step logs the
// full commit as "night-proof: proved=<sha>". PROOF_SHA, when set, says it directly.
export function provedFrom(env, stageLog) {
  if (env.PROOF_SHA) return env.PROOF_SHA;
  const m = String(stageLog || '').match(/night-proof: proved=([0-9a-f]{40})/);
  return m ? m[1] : '';
}

export async function reportNight(env = process.env, log = console.log) {
  const repo = env.GITHUB_REPOSITORY;
  const api = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
  const runId = env.GITHUB_RUN_ID;
  if (!repo || !env.GITHUB_TOKEN || !runId) throw new Error('GITHUB_REPOSITORY, GITHUB_TOKEN and GITHUB_RUN_ID are needed');
  const weekly = String(env.WEEKLY).toLowerCase() === 'true';
  const night = env.NIGHT || new Date().toISOString().slice(0, 10);
  const when = weekly ? 'Week' : 'Night';
  const titleFor = weekly ? weeklyTitleOf : titleOf;
  const stageTitle = weekly ? WEEKLY_STAGE_TITLE : STAGE_TITLE;
  const issueLabels = weekly ? ['bug', LABEL, WEEKLY_LABEL] : ['bug', LABEL, 'archon-triage'];
  const picked = String(env.PICKED || '').trim();
  const pickedNames = picked && picked !== 'all' ? new Set(picked.split(',').filter(Boolean)) : null;
  // Only a job that now runs weekly alone has its night issue closed by the week. A gate file that
  // cannot be read closes no night issue at all.
  let weeklyOnly = new Set();
  if (weekly) {
    try { weeklyOnly = weeklyJobs(readFileSync(env.GATE_FILE || GATE_FILE, 'utf8')); }
    catch (e) { log(`the gate file could not be read (${e.message}): the week closes no night issue`); }
  }
  const runLink = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${runId}`;
  const verdicts = verdictLines(env.SCENARIO_VERDICTS);
  if (env.SCENARIO_VERDICTS !== undefined && !verdicts.size) throw new Error('SCENARIO_VERDICTS holds no scenario verdict');
  let scenarios = env.SCENARIO_VERDICTS === undefined
    ? parseResults(env.RESULTS, env.CANDIDATE_ONLY)
    : new Map([...verdicts].map(([name, line]) => [name, line.startsWith('PASS ') ? 'success' : 'failure']));

  const call = async (method, path, body, okCodes = []) => {
    const res = await fetch(`${api}/repos/${repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok && !okCodes.includes(res.status)) {
      throw new Error(`${method} ${path}: GitHub answered ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    return res;
  };

  // The label.
  if ((await call('GET', `/labels/${LABEL}`, null, [404])).status === 404) {
    await call('POST', '/labels', { name: LABEL, color: 'b60205', description: 'A scenario failed on the nightly run of main' }, [422]);
    log(`created the label ${LABEL}`);
  }

  if (weekly && (await call('GET', `/labels/${WEEKLY_LABEL}`, null, [404])).status === 404) {
    await call('POST', '/labels', { name: WEEKLY_LABEL, color: 'fbca04', description: 'Failed on the weekly full run: an ordinary bug, never urgent, never holds up a release' }, [422]);
    log(`created the label ${WEEKLY_LABEL}`);
  }

  // Open issues of ours, by title.
  const open = new Map();
  for (let page = 1; ; page++) {
    const items = await (await call('GET', `/issues?state=open&labels=${LABEL}&per_page=100&page=${page}`)).json();
    for (const it of items) if (!it.pull_request && !open.has(it.title)) open.set(it.title, it.number);
    if (items.length < 100) break;
  }

  // What the failed jobs said: the run's jobs by display name, their logs on demand.
  let jobs = null;
  const runJobs = async () => {
    if (!jobs) {
      let names = {};
      try { names = jobNames(readFileSync(env.WORKFLOW_FILE || '.github/workflows/scenarios.yml', 'utf8')); } catch {}
      const list = await (await call('GET', `/actions/runs/${runId}/jobs?filter=latest&per_page=100`)).json();
      jobs = { names, list: list.jobs || [] };
    }
    return jobs;
  };
  const jobLog = async (jobName) => {
    try {
      await runJobs();
      const display = jobs.names[jobName] || jobName;
      const job = jobs.list.find((j) => j.name === display);
      if (!job) return null;
      if (job.conclusion === 'skipped') return { skipped: true };
      const log = await (await call('GET', `/actions/jobs/${job.id}/logs`)).text();
      return { text: lastLines(log), fail: failLine(log, jobName) };
    } catch {
      return null;
    }
  };

  // A failed stage ran no scenario. Report that shared prerequisite once, not once per skipped job.
  let stageResult = env.STAGE;
  if (!stageResult && !scenarios.size) {
    const observed = await runJobs();
    stageResult = observed.list.find((job) => job.name === (observed.names.stage || 'stage'))?.conclusion || '';
    const excluded = new Set(['stage', 'verdict', 'pr-image', ...String(env.CANDIDATE_ONLY || '').split(/\s+/).filter(Boolean)]);
    const idsByName = new Map(Object.entries(observed.names).map(([id, name]) => [name, id]));
    scenarios = new Map(observed.list.flatMap((job) => {
      const id = idsByName.get(job.name);
      return id && !excluded.has(id) ? [[id, job.conclusion || '']] : [];
    }));
  }
  // The night may have proved an older commit than the one this run started from. What it saw
  // says nothing about newer code: failures are still filed (they are real, for the proved commit,
  // and say which), but no issue is closed by it, and a scenario the proved checkout does not have
  // (its catalog row is absent there) is left out instead of judged from the current catalog.
  let older = '';
  if (!weekly && env.GITHUB_EVENT_NAME === 'schedule') {
    let proved = env.PROOF_SHA || '';
    if (!proved) {
      const stageJob = (await runJobs()).list.find((job) => job.name === (jobs.names.stage || 'stage'));
      if (stageJob) { try { proved = provedFrom(env, await (await call('GET', `/actions/jobs/${stageJob.id}/logs`)).text()); } catch {} }
    }
    if (!proved || proved !== env.GITHUB_SHA) {
      older = proved || 'a commit that could not be read from the stage job';
      if (proved) {
        try {
          const res = await call('GET', `/contents/scenarios/scenario-catalog.tsv?ref=${proved}`, null, [404]);
          if (res.ok) {
            const ids = new Set(String(await res.text()).split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t')[0]));
            for (const name of [...scenarios.keys()]) if (!ids.has(name)) { scenarios.delete(name); log(`skip   ${name}: not in the proved commit's catalog`); }
          } else log(`the proved commit's catalog was not found: nothing is left out`);
        } catch (e) { log(`the proved commit's catalog could not be read (${e.message})`); }
      }
    }
  }
  const provedNote = older ? `\n\nThe night proved ${older.slice(0, 12)}, not the run's own commit ${String(env.GITHUB_SHA || '').slice(0, 12)}.` : '';
  // A job the run did not pick ended skipped and is no failure of its own.
  if (pickedNames) for (const name of [...scenarios.keys()]) if (!pickedNames.has(name)) scenarios.delete(name);
  const stageEnded = stageResult && stageResult !== 'success' ? stageResult : '';
  if (stageEnded) {
    const number = open.get(stageTitle);
    const got = await jobLog('stage');
    const lines = got?.text || `The stage job ended ${stageEnded}; its log could not be read.`;
    const body = `${when} of ${night}: the shared stage job ended ${stageEnded}, so no scenario ran.${provedNote}\n\nRun: ${runLink}\n\nThe last lines:\n\n\`\`\`\n${lines}\n\`\`\`\n`;
    if (number) {
      await call('POST', `/issues/${number}/comments`, { body });
      log(`commented stage: still failing, night added to #${number}`);
    } else {
      const res = await (await call('POST', '/issues', { title: stageTitle, labels: issueLabels, body })).json();
      log(`opened stage: issue #${res.number}`);
    }
    return { failures: ['stage'] };
  }

  const failures = [];
  const aiAccount = []; // [name, its FAIL line]
  for (const [name, result] of scenarios) {
    const title = titleFor(name);
    const number = open.get(title);
    if (result === 'success') {
      // The week also closes the night's older issue of a scenario that now only runs weekly; a release
      // gate job still runs every night, and its night issue is closed by the night.
      if (older && (number || open.get(titleOf(name)))) { log(`kept   ${name}: passed on an older commit, issue left open`); continue; }
      const closing = [number, weekly && weeklyOnly.has(name) ? open.get(titleOf(name)) : undefined].filter(Boolean);
      if (!closing.length) { log(`ok     ${name}: passed, no issue open`); continue; }
      for (const n of closing) {
        await call('POST', `/issues/${n}/comments`, { body: `Passed on the ${weekly ? 'week' : 'night'} of ${night}: ${runLink}\n\nClosing.` });
        await call('PATCH', `/issues/${n}`, { state: 'closed', state_reason: 'completed' });
        log(`closed ${name}: passed, issue #${n} closed`);
      }
      continue;
    }
    const exactVerdict = verdicts.get(name);
    const why = result === 'failure' ? 'failed' : `could not run (its job ended ${result || 'with no result'})`;
    let lines;
    let fail = exactVerdict || '';
    if (exactVerdict) lines = exactVerdict;
    else {
      const got = await jobLog(name);
      fail = got?.fail || '';
      if (got && got.text) lines = fail && !got.text.includes(fail) ? `${fail}\n...\n${got.text}` : got.text;
      else if (got && got.skipped) lines = `The job did not run.`;
      else lines = `The job's log could not be read; the run link has it.`;
    }
    if (AI_ACCOUNT.test(fail)) { aiAccount.push([name, fail]); failures.push(name); log(`ai     ${name}: the tests' AI account did not answer, no issue of its own`); continue; }
    const body = `${when} of ${night}: ${name} ${why}.${provedNote}\n\nRun: ${runLink}\n\nThe last lines:\n\n\`\`\`\n${lines}\n\`\`\`\n`;
    if (number) {
      await call('POST', `/issues/${number}/comments`, { body });
      log(`commented ${name}: still failing, night added to #${number}`);
    } else {
      const res = await (await call('POST', '/issues', { title, labels: issueLabels, body })).json();
      open.set(title, res.number);
      log(`opened ${name}: issue #${res.number}`);
    }
    failures.push(name);
  }
  const aiIssue = open.get(AI_TITLE);
  if (aiAccount.length) {
    const body = `${when} of ${night}: ${aiAccount.length} scenario(s) stopped because the AI account the tests use did not answer. That says nothing about the product. Check the account behind the secret GODSPEED_SCENARIO_AI_KEY: its limit, its credit, its key.\n\nRun: ${runLink}\n\n\`\`\`\n${aiAccount.map(([, line]) => line).join('\n')}\n\`\`\`\n`;
    if (aiIssue) {
      await call('POST', `/issues/${aiIssue}/comments`, { body });
      log(`commented on the tests' AI account: ${when.toLowerCase()} added to #${aiIssue}`);
    } else {
      const res = await (await call('POST', '/issues', { title: AI_TITLE, labels: ['bug', LABEL], body })).json();
      log(`opened the tests' AI account: issue #${res.number}`);
    }
  } else if (aiIssue && scenarios.size) {
    await call('POST', `/issues/${aiIssue}/comments`, { body: `No scenario met it in the run of ${night}: ${runLink}\n\nClosing.` });
    await call('PATCH', `/issues/${aiIssue}`, { state: 'closed', state_reason: 'completed' });
    log(`closed the tests' AI account: issue #${aiIssue} closed`);
  }
  return { failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  reportNight().catch((e) => { console.error(`report-night: ${e.message}`); process.exit(1); });
}
