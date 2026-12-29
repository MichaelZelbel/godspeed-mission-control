#!/usr/bin/env node
// A job that can run on a pull request must not hold a write permission, a workflow must not use
// pull_request_target, and a checkout in such a job must not keep the token.
//
// WHY (28 December 2026). v2-integrated.yml had one job for pull requests and main, with
// `packages: write` and `id-token: write`; only the publish steps were skipped on a pull request,
// so the tests, the build and every download ran next to a token that could write to the image
// registry. The job was split in two; this test keeps it from coming back.
//
// No YAML library (no dependency): it reads just the part of YAML the workflow files use, and it
// FAILS when it meets something it does not understand, instead of passing silently.
// Usage: node tools/test-workflow-permissions.js [workflows folder]
"use strict";
const fs = require("fs");
const path = require("path");

const CHECKOUT_KEEPS_TOKEN = "checkout without persist-credentials: false";

// Real exceptions. Each names the file, the job and the permission, and says why it is allowed.
const EXCEPTIONS = [
  {
    file: "scenarios.yml",
    job: "pr-image",
    permission: "packages: write",
    reason:
      "It builds a pull request's head and pushes it as pr-<number>-<sha>, which the server scenarios pull. " +
      "It runs only for a branch of this repository, never for a fork, and the checkout keeps no token. No script of the pull " +
      "request runs on the machine itself: it is only built inside docker build, which does not get the token.",
  },
  {
    file: "scenarios.yml",
    job: "verdict",
    permission: "issues: write",
    reason:
      "On a pull request it checks out nothing and runs no code of it; it only reads the results of the other jobs. " +
      "The one step that uses the token (filing the night's issues) and the checkout run only on the nightly schedule or a run on main.",
  },
  {
    file: "docker.yml",
    job: "test",
    permission: CHECKOUT_KEEPS_TOKEN,
    reason:
      "Left as it is on purpose while another open pull request (#1693) changes docker.yml; the job's token is read-only, " +
      "so the open token can only read. Add persist-credentials: false there and delete this line.",
  },
];

class Unreadable extends Error {}

// ---------------------------------------------------------------------------
// A small reader: indentation, keys, lists and block scalars
// ---------------------------------------------------------------------------

function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).replace(/\s+$/, "");
  }
  return s.replace(/\s+$/, "");
}

// Lines become nodes {indent, text, body}. The lines of a block scalar (`run: |`) become the
// `body` of the line that opened it, so nothing inside a script is mistaken for a key.
function toNodes(src, name) {
  const raw = src.replace(/\r/g, "").split("\n");
  const nodes = [];
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i];
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    if (/\t/.test(line.match(/^\s*/)[0])) throw new Unreadable(`${name}: line ${i + 1} is indented with a tab`);
    const indent = line.match(/^ */)[0].length;
    const text = stripComment(line.slice(indent));
    const node = { indent, text, body: [], line: i + 1 };
    if (/(^|:\s)[|>][+-]?\d*$/.test(text)) {
      // The body is every following line that is blank or indented deeper than the opening line
      // (for "- run: |" that is deeper than the dash, which is also deeper than the key).
      let j = i + 1;
      while (j < raw.length && (/^\s*$/.test(raw[j]) || raw[j].match(/^ */)[0].length > indent)) { node.body.push(raw[j].trim()); j++; }
      i = j - 1;
    }
    nodes.push(node);
  }
  return nodes;
}

// The nodes below nodes[i]: every following node that is indented deeper (a list item's own
// key lines sit deeper than its dash, which is the same rule).
function childrenOf(nodes, i) {
  const out = [];
  for (let j = i + 1; j < nodes.length && nodes[j].indent > nodes[i].indent; j++) out.push(nodes[j]);
  return out;
}

function keyOf(text) {
  const m = /^(?:- +)?(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+)):(?:\s+(.*))?$/.exec(text);
  if (!m) return null;
  return { key: m[1] || m[2] || m[3], value: m[4] === undefined ? "" : m[4] };
}

// The direct child keys of nodes[i], as {key, value, node, index}.
function mapOf(nodes, i, name) {
  const kids = childrenOf(nodes, i);
  if (!kids.length) return [];
  const base = Math.min(...kids.map((k) => k.indent));
  const out = [];
  for (const k of kids) {
    if (k.indent !== base) continue;
    const kv = keyOf(k.text);
    if (!kv) throw new Unreadable(`${name}: line ${k.line} is not a "key: value" line: ${k.text}`);
    out.push({ ...kv, node: k, index: nodes.indexOf(k) });
  }
  return out;
}

const unquote = (s) => s.replace(/^(["'])(.*)\1$/, "$2").trim();

function readTriggers(nodes, on, name) {
  const v = on.value;
  if (v) {
    if (v.startsWith("{")) throw new Unreadable(`${name}: the triggers are written as a flow map; write them as a block`);
    const list = v.startsWith("[") ? v.replace(/^\[|\]$/g, "").split(",") : [v];
    return list.map((s) => unquote(s.trim())).filter(Boolean);
  }
  const kids = childrenOf(nodes, on.index);
  if (!kids.length) throw new Unreadable(`${name}: "on:" is empty`);
  const base = Math.min(...kids.map((k) => k.indent));
  const out = [];
  for (const k of kids.filter((x) => x.indent === base)) {
    const m = /^(?:- +)?(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))(?::.*)?$/.exec(k.text);
    if (!m) throw new Unreadable(`${name}: line ${k.line} is not a trigger: ${k.text}`);
    out.push(m[1] || m[2] || m[3]);
  }
  return out;
}

// Returns {write: [..names..]} or null when there is no permissions block.
function readPermissions(nodes, entries, name, where) {
  const p = entries.find((e) => e.key === "permissions");
  if (!p) return null;
  const v = unquote(p.value);
  if (v) {
    if (v === "read-all" || v === "{}") return { write: [] };
    if (v === "write-all") return { write: ["write-all"] };
    throw new Unreadable(`${name}: ${where} permissions "${v}" is not understood`);
  }
  const write = [];
  for (const e of mapOf(nodes, p.index, name)) {
    const val = unquote(e.value);
    if (!["read", "write", "none"].includes(val)) throw new Unreadable(`${name}: ${where} permission ${e.key}: "${val}" is not read, write or none`);
    if (val === "write") write.push(`${e.key}: write`);
  }
  return { write };
}

// A job's `if` says in plain words that it never runs on a pull request: it starts with a test of
// the event that excludes it, joined to the rest only by &&. Anything cleverer counts as "can run".
function neverOnPullRequest(expr) {
  const e = expr.replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "").trim();
  const head = /^github\.event_name\s*(==|!=)\s*'([a-z_]+)'(\s*&&|$)/.exec(e);
  if (!head) return false;
  const [, op, ev] = head;
  return (op === "!=" && ev === "pull_request") || (op === "==" && !ev.startsWith("pull_request"));
}

function readIf(nodes, job) {
  const e = mapOf(nodes, job.index, "").find((x) => x.key === "if");
  if (!e) return "";
  if (e.value && !/^[|>][+-]?$/.test(e.value)) return unquote(e.value);
  if (e.node.body.length) return e.node.body.join(" ").trim();
  return childrenOf(nodes, e.index).map((k) => k.text).join(" ");
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

const PR_TRIGGER = /^pull_request/;

function checkWorkflow(src, file, exceptions = EXCEPTIONS) {
  const name = file;
  const problems = [];
  const nodes = toNodes(src, name);
  const top = nodes.filter((n) => n.indent === 0).map((n) => ({ ...keyOf(n.text), node: n, index: nodes.indexOf(n) }));
  if (top.some((t) => !t.key)) throw new Unreadable(`${name}: a top-level line is not a "key: value" line`);
  const on = top.find((t) => t.key === "on" || t.key === "true");
  const jobsAt = top.find((t) => t.key === "jobs");
  if (!on) throw new Unreadable(`${name}: no "on:" found`);
  if (!jobsAt) throw new Unreadable(`${name}: no "jobs:" found`);
  const triggers = readTriggers(nodes, on, name);
  if (triggers.includes("pull_request_target")) problems.push(`${name}: uses pull_request_target, which runs with write rights on code from a pull request`);
  const onPr = triggers.some((t) => PR_TRIGGER.test(t));
  const workflowPerms = readPermissions(nodes, top, name, "workflow");
  const jobs = mapOf(nodes, jobsAt.index, name);
  if (!jobs.length) throw new Unreadable(`${name}: "jobs:" has no job`);
  for (const job of jobs) {
    const entries = mapOf(nodes, job.index, name);
    const jobPerms = readPermissions(nodes, entries, name, `job ${job.key}`);
    const canRunOnPr = onPr && !neverOnPullRequest(readIf(nodes, job));
    if (!canRunOnPr) continue;
    const perms = jobPerms || workflowPerms;
    if (!perms) {
      problems.push(`${name}: job ${job.key} can run on a pull request and has no permissions block (the default token may write)`);
    } else {
      for (const w of perms.write) {
        const allowed = exceptions.find((x) => x.file === file && x.job === job.key && x.permission === w);
        if (!allowed) problems.push(`${name}: job ${job.key} can run on a pull request and has ${w}`);
      }
    }
    // A checkout in such a job must not keep the token in .git/config.
    const steps = entries.find((e) => e.key === "steps");
    if (steps) {
      const kids = childrenOf(nodes, steps.index);
      kids.forEach((k, n) => {
        if (!/^- /.test(k.text) || k.indent !== Math.min(...kids.map((x) => x.indent))) return;
        let block = [k];
        for (let j = n + 1; j < kids.length && !(kids[j].indent === k.indent && /^- /.test(kids[j].text)); j++) block.push(kids[j]);
        const text = block.map((b) => b.text).join("\n");
        if (/uses:\s*actions\/checkout@/.test(text) && !/persist-credentials:\s*false/.test(text)) {
          if (!exceptions.some((x) => x.file === file && x.job === job.key && x.permission === CHECKOUT_KEEPS_TOKEN)) {
            problems.push(`${name}: job ${job.key} can run on a pull request and has a ${CHECKOUT_KEEPS_TOKEN} (line ${k.line})`);
          }
        }
      });
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------

let failed = 0;
function ok(label, cond, detail) {
  if (cond) console.log(`ok   ${label}`);
  else { failed++; console.log(`FAIL ${label}${detail ? `\n     ${detail}` : ""}`); }
}
function throws(fn) { try { fn(); return false; } catch (e) { return e instanceof Unreadable; } }

// The mistake itself, as v2-integrated.yml had it until 28 December 2026.
const OLD_V2 = `name: x
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  image:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      packages: write
      id-token: write   # the keyless signature
    env:
      PUBLISH: \${{ github.ref == 'refs/heads/main' }}
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - name: Publish
        if: env.PUBLISH == 'true'
        run: |
          echo "packages: write is only text in here"
`;
const bad = checkWorkflow(OLD_V2, "v2-integrated.yml");
ok("the old v2-integrated job (write rights on pull requests) fails", bad.length === 2 && /packages: write/.test(bad[0]) && /id-token: write/.test(bad[1]), bad.join(" | "));

const FIXED = OLD_V2.replace("      packages: write\n      id-token: write   # the keyless signature\n", "") + `  publish:
    needs: image
    if: \${{ github.event_name != 'pull_request' && github.ref == 'refs/heads/main' }}
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      packages: write
      id-token: write
    steps:
      - run: echo
`;
ok("a read-only job plus a publish job that a pull request never runs passes", checkWorkflow(FIXED, "v2-integrated.yml").length === 0, checkWorkflow(FIXED, "v2-integrated.yml").join(" | "));
ok("a publish job whose if lets a pull request in fails", checkWorkflow(FIXED.replace("github.event_name != 'pull_request' && ", "github.ref == 'refs/heads/main' || "), "x.yml").length === 2);
ok("a job with no permissions block and no workflow default fails", checkWorkflow(FIXED.replace("permissions:\n  contents: read\njobs:", "jobs:").replace("    permissions:\n      contents: read\n", ""), "x.yml").some((p) => /no permissions block/.test(p)));
ok("pull_request_target fails", checkWorkflow(OLD_V2.replace("  pull_request:\n", "  pull_request_target:\n").replace("      packages: write\n      id-token: write   # the keyless signature\n", ""), "x.yml").some((p) => /pull_request_target/.test(p)));
ok("a checkout that keeps its token in a pull request job fails", checkWorkflow(FIXED.replace("        with:\n          persist-credentials: false\n", ""), "x.yml").some((p) => /persist-credentials/.test(p)));
ok("a checkout exception is honoured", checkWorkflow(FIXED.replace("        with:\n          persist-credentials: false\n", ""), "x.yml", [{ file: "x.yml", job: "image", permission: CHECKOUT_KEEPS_TOKEN, reason: "t" }]).length === 0);
ok("an exception names file, job and permission", checkWorkflow(OLD_V2, "v2-integrated.yml", [{ file: "v2-integrated.yml", job: "image", permission: "packages: write", reason: "t" }]).length === 1);
ok("write-all is a write permission", checkWorkflow(FIXED.replace("permissions:\n  contents: read\njobs:", "permissions: write-all\njobs:").replace("    permissions:\n      contents: read\n    env:", "    env:"), "x.yml").some((p) => /write-all/.test(p)));
ok("a flow-map trigger list is refused, not guessed", throws(() => checkWorkflow(OLD_V2.replace("on:\n  push:\n    branches: [main]\n  pull_request:\n  workflow_dispatch:\n", "on: {push: {}, pull_request: {}}\n"), "x.yml")));
ok("a file without jobs is refused", throws(() => checkWorkflow("name: x\non: push\n", "x.yml")));
ok("an unknown permission value is refused", throws(() => checkWorkflow(OLD_V2.replace("packages: write", "packages: maybe"), "x.yml")));
ok("a workflow with no pull request trigger may write", checkWorkflow(OLD_V2.replace("  pull_request:\n", ""), "x.yml").length === 0);

// Every workflow file of this repository.
const dir = path.resolve(process.argv[2] || path.join(__dirname, "..", ".github", "workflows"));
const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();
ok(`there are workflow files to read (${files.length})`, files.length > 0);
for (const f of files) {
  let problems;
  try { problems = checkWorkflow(fs.readFileSync(path.join(dir, f), "utf8"), f); } catch (e) {
    if (!(e instanceof Unreadable)) throw e;
    problems = [`cannot be understood: ${e.message}`];
  }
  ok(`${f}: no pull request job holds a write permission`, problems.length === 0, problems.join("\n     "));
}
for (const x of EXCEPTIONS) {
  if (!fs.existsSync(path.join(dir, x.file))) continue;
  const src = fs.readFileSync(path.join(dir, x.file), "utf8");
  ok(`exception ${x.file} ${x.job} (${x.permission}) is still needed`, checkWorkflow(src, x.file, []).some((p) => p.includes(`job ${x.job} `) && p.includes(x.permission)), "remove it from the list");
}

console.log(failed ? `\n${failed} failed.` : "\nAll passed.");
process.exit(failed ? 1 : 0);
