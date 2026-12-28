// 0.4.0, from the work talks of 14 and 15 October 2026: the talk job's model wrote the opening in
// about a minute from the brief, and the talk opened unprepared. Now a job of its own prepares each
// talk ahead in coach/<area>/prep/<talk date>.md: the talk opens from that file
// (`talk open --from-prep`), the brief carries it whole, every interface carries its talk card while
// the talk is open, and `prep-due` says which coming talks still need one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readArea } from "../lib/areas.mjs";
import { brief, continuingTalkDay } from "../lib/brief.mjs";
import { gate } from "../lib/gate.mjs";
import { prepForBrief, prepDue, rhythmDrop, countsAsTalkDay, prepProblem, readPrep } from "../lib/prep.mjs";
import { tmpMission, area, S } from "./helpers.mjs";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "godspeed-coach.mjs");
function cli(mc, nowIso, ...args) {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "coach-app-"));
  const r = spawnSync(process.execPath, [BIN, ...args, "--godspeed", mc], {
    encoding: "utf8", env: { ...process.env, GODSPEED_NOW: nowIso, GODSPEED_COACH_GIT_SYNC: "off", GODSPEED_COACH_APP: app },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

const OPENING = "From your coach, your weekly work and money talk: you want a buffer of six months and have about three. Keep the target, or move the date?";
const CARD = [
  OPENING,
  "My moves: 1. Put 400 euro a month aside from November. 2. Drop the second hosting plan.",
  "- Savings: about 18,000 euro (2026-10-12, his own words in the last talk)",
  "- Costs: about 3,000 euro a month (2026-10-01, the budget sheet)",
  "The question I most want his view on: is six months still the number?",
].join("\n");
const prep = ({ area: a = "work", talk = "2026-10-21 19:00", state = "ready", opening = OPENING, card = CARD, prepared = "2026-10-20T08:12:00Z" } = {}) => [
  `AREA: ${a}`, `TALK: ${talk}`, ...(prepared === null ? [] : [`PREPARED: ${prepared}`]), `STATE: ${state}`, "",
  "## The opening", opening, "",
  "## Talk card", card, "",
  "## Where he stands", "- Savings about 18,000 euro (2026-10-12, last talk)", "",
  "## What changed since the last talk", "- He paid the tax bill (2026-10-16, journal)", "",
  "## The world this week", "### Rates", "- The central bank decides on 29 October (https://example.org/b)", "",
  "## Opportunities", "- None strong enough this week.", "",
  "## What I think", "Keep the target and save 400 a month.", "",
  "## Gaps", "- His November costs.", "",
  "## Cut, and why", "- A newsletter swap: too small.", "",
].join("\n");

const research = ["GOAL: buffer", "UPDATED: 2026-10-20", "", "## The limit now", "LIMIT: no money comes in besides salary.", "", "## Openings", "- 2026-11-03: an online hackathon.", ""].join("\n");
const mission = (extra = {}) => tmpMission({
  "coach/settings.json": JSON.stringify({ timezone: "Europe/Berlin", git_sync: "off" }),
  "coach/work/area.md": area({ AREA: "work", TITLE: "Work and money", RHYTHM: "weekly wednesday", STARTS: "2026-10-14", SERVES: "buffer" }),
  "coach/work/questions.md": "### 2026-10-01: The buffer\nHow big should it be?\n",
  "goals/buffer.md": "TITLE: A savings buffer\nMEASURE: euro\n\n## Log\n- 2026-10-14 BET W-1 150 -> 240\n",
  "goals/research/buffer/brief.md": research,
  ...extra,
});
const work = (mc) => readArea(path.join(mc, "coach", "work"));
const record = (mc, d, a = "work") => fs.readFileSync(path.join(mc, "coach", a, "talks", `${d}.md`), "utf8");

test("talk open --from-prep opens with the prepared opening, keeps the talk card and prints the opening", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep() });
  const r = cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `Opened: coach/work/talks/2026-10-21.md. The opening, to send exactly as it is:\n\n${OPENING}`);
  const rec = record(mc, "2026-10-21");
  assert.match(rec, /^PREP: coach\/work\/prep\/2026-10-21\.md$/m);
  assert.ok(rec.includes(`## What was read\nthe prepared talk coach/work/prep/2026-10-21.md\n\n## The opening\n${OPENING}\n\n## Prepared\n${CARD}\n\n## What you said\n`));
  // Opened again (a retry): the first record stays, and the opening is not printed a second time.
  const again = cli(mc, "2026-10-21T18:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md");
  assert.equal(again.out, "Already open: coach/work/talks/2026-10-21.md (kept the first opening)");
  // --read still says what was read; --json carries the opening; an absolute path works too.
  const mc2 = mission({ "coach/work/prep/2026-10-21.md": prep() });
  const j = cli(mc2, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", path.join(mc2, "coach", "work", "prep", "2026-10-21.md"), "--read", "the dossier", "--json");
  assert.equal(JSON.parse(j.out).opening, OPENING);
  assert.match(record(mc2, "2026-10-21"), /## What was read\nthe dossier\n/);
  assert.match(record(mc2, "2026-10-21"), /^PREP: coach\/work\/prep\/2026-10-21\.md$/m);
});

test("talk open --from-prep --shown on a talk day names the earlier unanswered talk in the sealed opening and closes it", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep(), "coach/work/talks/2026-10-14.md": "TALK: work\nDATE: 2026-10-14\nSTATE: opened\nOPENED: 2026-10-14T17:00:00Z\nFOLLOW-UP: \n\n## What was read\nx\n\n## The opening\nEarlier.\n\n## What you said\n\n## What changed\n\n" });
  const b = cli(mc, "2026-10-21T17:00:00Z", "brief", "work");
  assert.match(b.out, /talk of 2026-10-14 is still open with no reply/);
  assert.match(b.out, /do not add another/);
  const r = cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md", "--shown");
  assert.equal(r.code, 0, r.err);
  const rec = record(mc, "2026-10-21");
  assert.match(rec, /^PREP: coach\/work\/prep\/2026-10-21\.md$/m);
  assert.ok(rec.includes(`## The opening\n${OPENING}\n\nYour Work and money talk of 2026-10-14 got no reply, so I closed it as not held.\n`));
  assert.equal(r.out.split("2026-10-14").length, 2, "named once");
  assert.match(fs.readFileSync(path.join(mc, "coach", "work", "talks", "2026-10-14.md"), "utf8"), /^STATE: not-held$/m);
});

test("talk open --from-prep --shown never closes an earlier talk with a reply, nor on a day that is not a talk day", () => {
  const earlier = (said) => "TALK: work\nDATE: 2026-10-14\nSTATE: opened\nOPENED: 2026-10-14T17:00:00Z\nFOLLOW-UP: \n\n## What was read\nx\n\n## The opening\nEarlier.\n\n## What you said\n" + said + "\n## What changed\n\n";
  const state = (mc) => fs.readFileSync(path.join(mc, "coach", "work", "talks", "2026-10-14.md"), "utf8").match(/^STATE: (.*)$/m)[1];
  const replied = mission({ "coach/work/prep/2026-10-21.md": prep(), "coach/work/talks/2026-10-14.md": earlier("- 19:10 it went badly\n") });
  cli(replied, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md", "--shown");
  assert.equal(state(replied), "opened");
  assert.ok(!record(replied, "2026-10-21").includes("got no reply"));
  const offDay = mission({ "coach/work/prep/2026-10-22.md": prep(), "coach/work/talks/2026-10-14.md": earlier("") });
  cli(offDay, "2026-10-22T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-22.md", "--shown", "--date", "2026-10-22");
  assert.equal(state(offDay), "opened");
  const fresh = mission({ "coach/work/prep/2026-10-22.md": prep(), "coach/work/talks/2026-10-14.md": earlier("") });
  const b = cli(fresh, "2026-10-22T17:00:00Z", "brief", "work");
  assert.match(b.out, /talk of 2026-10-14 is still open and today is not a talk day.*continue that talk/);
  assert.ok(!b.out.includes("talk open work"), "no open command on an off day with an earlier open talk");
});

test("talk open --from-prep refuses a preparation that is not ready, and opens nothing", () => {
  const cases = [
    [prep({ state: "draft" }), /its STATE is draft, not ready/],
    [prep({ opening: "" }), /its section "The opening" is empty/],
    [prep({ card: "" }), /its section "Talk card" is empty/],
    [prep({ opening: "", card: "" }), /its sections "The opening" and "Talk card" are empty/],
    [prep({ area: "health" }), /it is for the health talk, not the Work and money talk/],
    [prep().replace("STATE: ready\n", ""), /its STATE is missing, not ready/],
  ];
  for (const [text, why] of cases) {
    const mc = mission({ "coach/work/prep/2026-10-21.md": text });
    const r = cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md");
    assert.equal(r.code, 1);
    assert.match(r.err, /^The prepared talk coach\/work\/prep\/2026-10-21\.md cannot open a talk: /);
    assert.match(r.err, why);
    assert.match(r.err, /Nothing was opened\.$/);
    assert.equal(fs.existsSync(path.join(mc, "coach", "work", "talks", "2026-10-21.md")), false);
  }
  const mc = mission();
  assert.match(cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md").err, /cannot open a talk: there is no such file/);
  const both = cli(mission({ "coach/work/prep/2026-10-21.md": prep() }), "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md", "--opening", "Hi.");
  assert.equal(both.code, 1);
  assert.match(both.err, /either from the prepared talk \(--from-prep\) or with --opening and --prepared, not both/);
});

test("the brief carries a ready preparation whole, before the queued question, and prints the --from-prep command", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep() });
  const b = brief(mc, S, work(mc), "2026-10-21");
  const home = mc.replace(/\\/g, "/");
  assert.ok(b.includes(`Record: coach/work/talks/2026-10-21.md, created by (run it exactly like this): godspeed-coach talk open work --godspeed "${home}" --from-prep "coach/work/prep/2026-10-21.md". The opening is written: this command saves it with the talk card and prints it, and your final answer is that opening, exactly as printed.`));
  assert.doesNotMatch(b, /--opening "<the opening>"/);
  const at = b.indexOf("\n## The prepared talk (coach/work/prep/2026-10-21.md)\nAREA: work\nTALK: 2026-10-21 19:00\nPREPARED: 2026-10-20T08:12:00Z\nSTATE: ready\n\n### The opening\n");
  assert.ok(at > 0, "the whole file, its headings one level down");
  assert.ok(b.indexOf("## Question queued for this talk") > at, "before the queued question");
  assert.ok(b.includes(`### Talk card\n${CARD}\n`));
  assert.ok(b.includes("### The world this week\n#### Rates\n"));
  assert.ok(b.includes("### Cut, and why\n- A newsletter swap: too small."));
  // The preparation supersedes the goal research: its sections are left out, the goal's line stays.
  assert.doesNotMatch(b, /What the research found/);
  assert.match(b, /^## Goals it serves\n- buffer: A savings buffer \(measure: euro\)$/m);
});

test("without a ready preparation the brief is as before", () => {
  for (const extra of [{}, { "coach/work/prep/2026-10-21.md": prep({ state: "draft" }) }, { "coach/work/prep/2026-10-21.md": prep({ card: "" }) }]) {
    const mc = mission(extra);
    const b = brief(mc, S, work(mc), "2026-10-21");
    assert.doesNotMatch(b, /The prepared talk|--from-prep/);
    assert.match(b, /--opening "<the opening>" --prepared "<two to four more things from the research,/);
    assert.match(b, /^## What the research found for A savings buffer \(updated 2026-10-20\)$/m);
  }
});

test("a talk they start themselves uses the next scheduled talk's preparation within a week, else today's or yesterday's", () => {
  // Monday 2026-10-19: the next work talk is Wednesday the 21st.
  const next = mission({ "coach/work/prep/2026-10-21.md": prep({ prepared: "2026-10-19T07:00:00Z" }), "coach/work/prep/2026-10-19.md": prep({ talk: "2026-10-19 10:00", opening: "Today's.", prepared: "2026-10-19T07:00:00Z" }) });
  assert.equal(prepForBrief(work(next), "2026-10-19").date, "2026-10-21");
  assert.match(cli(next, "2026-10-19T08:00:00Z", "brief", "work").out, /--from-prep "coach\/work\/prep\/2026-10-21\.md"/);
  assert.equal(prepForBrief(work(next), "2026-10-14"), null, "a talk day uses only its own preparation");
  const week = mission({ "coach/work/prep/2026-10-28.md": prep({ talk: "2026-10-28 19:00" }) });
  assert.equal(prepForBrief(work(week), "2026-10-22").date, "2026-10-28", "six days ahead is near enough");
  assert.equal(prepForBrief(work(week), "2026-10-20"), null, "only the next talk is looked at, not the one after");
  const today = mission({ "coach/work/prep/2026-10-19.md": prep({ talk: "2026-10-19 10:00" }) });
  assert.equal(prepForBrief(work(today), "2026-10-19").date, "2026-10-19");
  const yesterday = mission({ "coach/work/prep/2026-10-18.md": prep({ talk: "2026-10-18 21:00" }) });
  assert.equal(prepForBrief(work(yesterday), "2026-10-19").date, "2026-10-18");
  // Every two weeks: the next talk eight days away is not within the next seven.
  const biweekly = mission({ "coach/work/area.md": area({ AREA: "work", TITLE: "Work and money", RHYTHM: "every 2 weeks wednesday", STARTS: "2026-10-14", SERVES: "buffer" }), "coach/work/prep/2026-10-28.md": prep({ talk: "2026-10-28 19:00" }) });
  assert.equal(prepForBrief(work(biweekly), "2026-10-20"), null, "eight days ahead is too far");
  assert.equal(prepForBrief(work(biweekly), "2026-10-21").date, "2026-10-28", "seven days ahead is near enough");
});

test("a preparation one talk already opened with is not carried again, so the scheduled talk never repeats its opening", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep({ prepared: "2026-10-19T07:00:00Z" }) });
  // Monday they start the talk themselves, from Wednesday's preparation.
  assert.equal(cli(mc, "2026-10-19T08:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md").code, 0);
  assert.equal(prepForBrief(work(mc), "2026-10-21"), null);
  const g = gate(mc, S, new Date("2026-10-21T17:00:00Z"), path.join(fs.mkdtempSync(path.join(os.tmpdir(), "coach-gate-")), "state.json"));
  assert.ok(g.wake);
  assert.doesNotMatch(g.output, /--from-prep "|^## The prepared talk/m);
  assert.match(g.output, /--opening "<the opening>"/);
  // And the job that prepares talks is told Wednesday needs a fresh one.
  assert.deepEqual(prepDue(mc, S, new Date("2026-10-19T09:00:00Z"), 72).map((x) => x.date), ["2026-10-21"]);
  // A fresh preparation, with another opening, is carried.
  fs.writeFileSync(path.join(mc, "coach", "work", "prep", "2026-10-21.md"), prep({ opening: "From your coach, your weekly work and money talk: a new thing. Will you?" }));
  assert.equal(prepForBrief(work(mc), "2026-10-21").date, "2026-10-21");
});

test("the talk job's gate hands the model the preparation and the step that opens from it", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep() });
  const g = gate(mc, S, new Date("2026-10-21T17:00:00Z"), path.join(fs.mkdtempSync(path.join(os.tmpdir(), "coach-gate-")), "state.json"));
  assert.ok(g.wake);
  assert.match(g.output, /--from-prep "coach\/work\/prep\/2026-10-21\.md"/);
  assert.match(g.output.replace(/\s+/g, " "), /1\. If the brief carries a prepared talk \(its section "The prepared talk"\), that is the preparation and the opening is written: skip steps 2 to 4, run the open command the brief prints \(with `--from-prep`\) as step 5 says, and your final answer is the opening it prints, exactly\./);
});

const threeAreas = (extra = {}) => tmpMission({
  "coach/settings.json": JSON.stringify({ timezone: "Europe/Berlin", git_sync: "off" }),
  "coach/health/area.md": area({ STARTS: "2026-10-04" }),
  "coach/work/area.md": area({ AREA: "work", TITLE: "Work and money", RHYTHM: "weekly wednesday", STARTS: "2026-10-14" }),
  "coach/relationships/area.md": area({ AREA: "relationships", TITLE: "Love and relationships", RHYTHM: "weekly friday", STARTS: "2026-10-23" }),
  "coach/reading/area.md": area({ AREA: "reading", TITLE: "Reading", RHYTHM: "none" }),
  "coach/psychology/area.md": area({ AREA: "psychology", TITLE: "Psychology", RHYTHM: "daily", STATUS: "paused" }),
  ...extra,
});

test("prep-due lists each area whose next talk starts within the hours given and has no ready preparation, soonest first", () => {
  const mc = threeAreas();
  // Thursday 2026-10-15, 23:00 in Berlin.
  const at = "2026-10-15T21:00:00Z";
  const j = cli(mc, at, "prep-due", "--within-hours", "200", "--json");
  assert.equal(j.code, 0, j.err);
  assert.deepEqual(JSON.parse(j.out), [
    { area: "health", title: "Health and fitness", date: "2026-10-18", time: "19:00", timezone: "Europe/Berlin", file: "coach/health/prep/2026-10-18.md", stale: false },
    { area: "work", title: "Work and money", date: "2026-10-21", time: "19:00", timezone: "Europe/Berlin", file: "coach/work/prep/2026-10-21.md", stale: false },
    { area: "relationships", title: "Love and relationships", date: "2026-10-23", time: "19:00", timezone: "Europe/Berlin", file: "coach/relationships/prep/2026-10-23.md", stale: false },
  ]);
  assert.equal(cli(mc, at, "prep-due", "--within-hours", "72").out, "health: Health and fitness, Sunday 2026-10-18 at 19:00 (Europe/Berlin), prepare coach/health/prep/2026-10-18.md");
  assert.equal(cli(mc, at, "prep-due", "--within-hours", "24").out, "Nothing to prepare.");
  assert.equal(cli(mc, at, "prep-due", "--within-hours", "24", "--json").out, "[]");
  // The window ends at the talk's start: 18:59 Sunday is not yet within it.
  assert.equal(cli(mc, "2026-10-15T17:00:00Z", "prep-due", "--within-hours", "71.9").out, "Nothing to prepare.");
  assert.match(cli(mc, "2026-10-15T17:00:00Z", "prep-due", "--within-hours", "72").out, /^health: /);
  for (const bad of [[], ["--within-hours", "0"], ["--within-hours", "soon"]]) {
    const r = cli(mc, at, "prep-due", ...bad);
    assert.equal(r.code, 1);
    assert.match(r.err, /godspeed-coach prep-due --within-hours <hours>/);
  }
});

test("prep-due leaves out a talk that is prepared or already open, and lists one whose preparation is a draft", () => {
  const mc = threeAreas({
    "coach/health/prep/2026-10-18.md": prep({ area: "health", talk: "2026-10-18 19:00", prepared: "2026-10-17T10:00:00Z" }),
    "coach/work/prep/2026-10-21.md": prep({ state: "draft" }),
    "coach/relationships/talks/2026-10-23.md": "TALK: relationships\nDATE: 2026-10-23\nSTATE: opened\n\n## The opening\nHi.\n",
  });
  assert.deepEqual(JSON.parse(cli(mc, "2026-10-17T11:00:00Z", "prep-due", "--within-hours", "200", "--json").out).map((x) => x.area), ["work"]);
  // Today's talk has started: the next one is a week on.
  const sunday = threeAreas();
  assert.deepEqual(prepDue(sunday, S, new Date("2026-10-18T17:30:00Z"), 24 * 8).map((x) => `${x.area} ${x.date}`), ["work 2026-10-21", "relationships 2026-10-23", "health 2026-10-25"]);
});

// A preparation written days ahead is out of date by the evening the talk opens. Fresh means
// PREPARED at most 48 hours before the talk starts; a stale one is listed again, so the hourly job
// prepares it anew, and until then the brief and the open command keep using it.
test("prep-due lists a stale preparation again, and the brief and talk open keep using it until a fresh one replaces it", () => {
  // Wednesday 2026-10-21 19:00 in Berlin is 17:00 UTC.
  const at = "2026-10-20T12:00:00Z";
  const listed = (text) => JSON.parse(cli(mission({ "coach/work/prep/2026-10-21.md": text }), at, "prep-due", "--within-hours", "40", "--json").out);
  // Three days before: stale. Thirty hours before: fresh. Exactly 48 hours before: still fresh.
  assert.deepEqual(listed(prep({ prepared: "2026-10-18T17:00:00Z" })), [{ area: "work", title: "Work and money", date: "2026-10-21", time: "19:00", timezone: "Europe/Berlin", file: "coach/work/prep/2026-10-21.md", stale: true, prepared: "2026-10-18T17:00:00Z" }]);
  assert.deepEqual(listed(prep({ prepared: "2026-10-20T11:00:00Z" })), []);
  assert.deepEqual(listed(prep({ prepared: "2026-10-19T17:00:00Z" })), []);
  assert.equal(listed(prep({ prepared: "2026-10-19T16:59:00Z" }))[0].stale, true);
  // No readable PREPARED time cannot show it is fresh.
  assert.deepEqual(listed(prep({ prepared: null })).map((x) => [x.stale, x.prepared]), [[true, ""]]);
  assert.deepEqual(listed(prep({ prepared: "last week" })).map((x) => [x.stale, x.prepared]), [[true, ""]]);
  // A missing or draft one is listed as before, not stale.
  assert.deepEqual(listed(prep({ state: "draft", prepared: "2026-10-18T17:00:00Z" })).map((x) => x.stale), [false]);
  // In words, with the time in the talk's own zone.
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep({ prepared: "2026-10-18T17:00:00Z" }) });
  assert.equal(cli(mc, at, "prep-due", "--within-hours", "40").out, "work: Work and money, Wednesday 2026-10-21 at 19:00 (Europe/Berlin), prepare coach/work/prep/2026-10-21.md (stale, prepared 2026-10-18 19:00)");
  assert.match(cli(mission({ "coach/work/prep/2026-10-21.md": prep({ prepared: null }) }), at, "prep-due", "--within-hours", "40").out, /\(stale, no PREPARED time\)$/);
  // Until a fresh one replaces it, the stale file is still the talk's preparation.
  assert.match(cli(mc, "2026-10-21T17:00:00Z", "brief", "work").out, /--from-prep "coach\/work\/prep\/2026-10-21\.md"/);
  const open = cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md");
  assert.equal(open.code, 0, open.err);
  // Opened, it needs nothing more.
  assert.equal(cli(mc, "2026-10-21T17:05:00Z", "prep-due", "--within-hours", "40").out, "Nothing to prepare.");
});

test("the health talk of 18 October: prepared on the 15th, it is listed as stale once the talk is 40 hours away", () => {
  const mc = tmpMission({
    "coach/settings.json": JSON.stringify({ timezone: "Europe/Berlin", git_sync: "off" }),
    "coach/health/area.md": area({ STARTS: "2026-10-04" }),
    "coach/health/prep/2026-10-18.md": prep({ area: "health", talk: "2026-10-18 19:00", prepared: "2026-10-15T22:10:29Z" }),
  });
  // The talk starts at 17:00 UTC on Sunday; 40 hours before is Saturday 01:00 UTC, 03:00 in Berlin.
  assert.equal(cli(mc, "2026-10-17T00:59:00Z", "prep-due", "--within-hours", "40").out, "Nothing to prepare.");
  assert.equal(cli(mc, "2026-10-17T01:00:00Z", "prep-due", "--within-hours", "40").out, "health: Health and fitness, Sunday 2026-10-18 at 19:00 (Europe/Berlin), prepare coach/health/prep/2026-10-18.md (stale, prepared 2026-10-16 00:10)");
  // Prepared again on Saturday morning: fresh, and nothing to prepare.
  fs.writeFileSync(path.join(mc, "coach", "health", "prep", "2026-10-18.md"), prep({ area: "health", talk: "2026-10-18 19:00", prepared: "2026-10-17T06:00:00Z" }));
  assert.equal(cli(mc, "2026-10-17T07:00:00Z", "prep-due", "--within-hours", "40").out, "Nothing to prepare.");
});

test("an open talk from a preparation carries its whole talk card and names the file that holds the depth", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep() });
  assert.equal(cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md").code, 0);
  const block = cli(mc, "2026-10-21T17:30:00Z", "context", "--hook", "claude").out.split("\n");
  const at = block.findIndex((l) => l.startsWith("- Open talk: Work and money (id for commands: work), opened today at 19:00, record coach/work/talks/2026-10-21.md."));
  assert.ok(at > 0, block.join("\n"));
  assert.deepEqual(block.slice(at + 1, at + 12), [
    `  It opened with: "${OPENING}"`,
    "  Talk card, prepared ahead (the short version; coach/work/prep/2026-10-21.md holds the depth):",
    ...CARD.split("\n").map((l) => `  ${l}`),
    // The Telegram test of 15 October 2026: two paragraphs for "Why should I move the date?", and
    // another add-on's offers for "What else do you have for me?". The block says how to go on.
    "  Everything needed to continue this talk is here: answer from it without running commands or looking things up, unless they ask for something it lacks (then read coach/work/prep/2026-10-21.md once).",
    `  While this talk is open, a question like "what else do you have?", "what do you suggest?" or "what should I do?" is about this talk: answer from the card's moves.`,
    "  Every answer is two sentences at most, about 300 characters, a closing question included: one that answers, and if needed one that asks or suggests.",
    "  If they ask what was researched or how, run `godspeed-coach talk evidence work` once and answer from what it prints; never claim how long or how widely research ran.",
  ]);
  assert.equal(block.length, at + 12, "nothing after it but the end of the block");
  // A card longer than about 1600 characters is cut by whole lines.
  const long = Array.from({ length: 40 }, (_, i) => `- line ${i}: ${"a number with its date and source, ".repeat(2)}`).join("\n");
  const mc2 = mission({ "coach/work/prep/2026-10-21.md": prep({ card: long }) });
  cli(mc2, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md");
  const lines = cli(mc2, "2026-10-21T17:30:00Z", "context").out.split("\n");
  const start = lines.findIndex((l) => l.startsWith("  Talk card, prepared ahead"));
  const end = lines.findIndex((l) => l.startsWith("  Everything needed"));
  const card = lines.slice(start + 1, end);
  assert.equal(card.at(-1), "  ...");
  assert.ok(card.slice(0, -1).join("\n").length <= 1600 && card.length >= 15, `${card.length} lines`);
  for (const l of card.slice(0, -1)) assert.match(l, /^ {2}- line \d+: .*source,$/);
});

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8").replace(/\r/g, "").replace(/\s+/g, " ");

test("the recipe: a prepared talk opens as written, and the talk goes on like two people deciding something", () => {
  const text = read("skill/coach/SKILL.md");
  const opening = text.split("## Opening a talk")[1].split("## Continuing a talk")[0];
  assert.match(opening, /^ The talk job wakes you/);
  assert.match(opening, / 1\. If the brief carries a prepared talk \(its section "The prepared talk"\), that is the preparation and the opening is written: skip steps 2 to 4, run the open command the brief prints \(with `--from-prep`\) as step 5 says, and your final answer is the opening it prints, exactly\. 2\. Do what the brief's \*\*Preparation\*\* says/);
  assert.match(opening, / 5\. Create the record BEFORE you answer, with the command line exactly as the brief prints it/);
  assert.match(opening, / 7\. Your final answer is the opening and nothing else\./);
  const continuing = text.split("## Continuing a talk")[1].split("## Closing a talk")[0];
  assert.match(continuing, /3\. Talk like two people deciding something together, in the area's tone\. An answer is two sentences at most, the closing question included; a suggestion is one sentence\. When they ask what you think, say it and why in one sentence, then ask how they see it; disagree when the evidence does\. The talk card in the block is the short version; the prepared talk file \(`coach\/<area>\/prep\/<date>\.md`\) holds the depth, so when the card does not answer them, read that file once rather than searching anywhere else\./);
  assert.doesNotMatch(continuing, /Answer like a person across the table/);
  assert.doesNotMatch(text, /[–—]/, "no long dash in the recipe");
});

// A talk asked for in the chat is opened as seen (--shown), and without a
// messenger a talk that waits for the chat carries its talk card after its line.
test("in the chat: the --from-prep command ends with --shown, and a waiting talk carries its talk card", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep(), "coach/settings.json": JSON.stringify({ timezone: "Europe/Berlin", git_sync: "off", talk_delivery: "chat" }) });
  assert.match(cli(mc, "2026-10-21T08:00:00Z", "brief", "work").out, /--from-prep "coach\/work\/prep\/2026-10-21\.md" --shown\. The opening is written/);
  const g = gate(mc, { ...S, talk_delivery: "chat" }, new Date("2026-10-21T17:00:00Z"), path.join(fs.mkdtempSync(path.join(os.tmpdir(), "coach-gate-")), "state.json"));
  assert.match(g.output, /--from-prep "coach\/work\/prep\/2026-10-21\.md"\. The opening is written/, "the scheduled talk's brief has no --shown");
  assert.equal(cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md").code, 0);
  const block = cli(mc, "2026-10-21T17:30:00Z", "context").out.split("\n");
  const at = block.findIndex((l) => l.startsWith("- Waiting talk: Work and money"));
  assert.ok(at > 0, block.join("\n"));
  assert.equal(block[at + 1], "  Talk card, prepared ahead (the short version; coach/work/prep/2026-10-21.md holds the depth):");
  assert.equal(block[at + 2], `  ${OPENING}`);
});

// 0.4.3: the job that prepares each talk the day before (in Godspeed Mission Control, mc-coach-prep
// with the coach-prep recipe) asks the coach about one talk after it ran: is the file ready to open
// the talk, and is it fresh? A person can ask the same. It only reads.
test("prep-check says whether one talk's preparation can open it, and whether it is stale", () => {
  const at = "2026-10-20T12:00:00Z";
  const check = (files, ...args) => cli(mission(files), at, "prep-check", "work", ...args);
  const none = check({}, "--date", "2026-10-21");
  assert.equal(none.code, 1);
  assert.equal(none.out, "not ready: coach/work/prep/2026-10-21.md: there is no such file");
  assert.deepEqual(JSON.parse(check({}, "--date", "2026-10-21", "--json").out), {
    area: "work", title: "Work and money", date: "2026-10-21", time: "19:00", timezone: "Europe/Berlin", file: "coach/work/prep/2026-10-21.md",
    talk_day: true, ready: false, problem: "there is no such file", stale: false, prepared: "", research_domains: [], goals: ["buffer"],
  });
  // Ready and fresh; the day is the talk's next one when no --date is given.
  const fresh = check({ "coach/work/prep/2026-10-21.md": prep({ prepared: "2026-10-20T11:00:00Z" }) });
  assert.equal(fresh.code, 0, fresh.err);
  assert.equal(fresh.out, "ready: coach/work/prep/2026-10-21.md, prepared 2026-10-20 13:00");
  // Ready, but written more than 48 hours before the talk.
  const stale = check({ "coach/work/prep/2026-10-21.md": prep({ prepared: "2026-10-18T17:00:00Z" }) }, "--date", "2026-10-21", "--json");
  assert.equal(stale.code, 0);
  assert.deepEqual([JSON.parse(stale.out).ready, JSON.parse(stale.out).stale, JSON.parse(stale.out).prepared], [true, true, "2026-10-18T17:00:00Z"]);
  assert.match(check({ "coach/work/prep/2026-10-21.md": prep({ prepared: "2026-10-18T17:00:00Z" }) }).out, /, stale: more than 48 hours before the talk$/);
  // A draft, or a file for another area, cannot open the talk.
  const draft = check({ "coach/work/prep/2026-10-21.md": prep({ state: "draft" }) });
  assert.equal(draft.code, 1);
  assert.equal(draft.out, "not ready: coach/work/prep/2026-10-21.md: its STATE is draft, not ready");
  assert.match(check({ "coach/work/prep/2026-10-21.md": prep({ area: "health" }) }).out, /it is for the health talk, not the Work and money talk/);
  // A day that is not a talk day says so.
  const thursday = JSON.parse(check({}, "--date", "2026-10-22", "--json").out);
  assert.equal(thursday.talk_day, false);
  assert.match(check({}, "--date", "2026-10-22").out, /\(2026-10-22 is not a day of the Work and money talk\)$/);
  // An area with no talk has nothing to prepare.
  const reading = cli(mission({ "coach/reading/area.md": area({ AREA: "reading", TITLE: "Reading", RHYTHM: "none" }) }), at, "prep-check", "reading");
  assert.equal(reading.code, 1);
  assert.match(reading.err, /The Reading area has no talk to prepare/);
});

// Ticket 05 of 2.0.0-beta.16 (#135): a talk without a usable preparation says so, and the evidence
// of a ready one stays reachable.
import { prepWords, prepMissing } from "../lib/prep.mjs";
import crypto from "node:crypto";

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const addDomain = (mc) => { const f = path.join(mc, "coach", "work", "area.md"); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("\nLIMIT:", "\nRESEARCH DOMAIN: income | new earning paths\nLIMIT:")); };
const withDomains = (mc, verdict) => {
  const dir = path.join(mc, "coach", "work");
  addDomain(mc);
  const file = path.join(dir, "prep", "2026-10-21.md");
  const text = prep().replace("## Cut, and why", "## Routes\nRoute: a hackathon (https://example.org/r)\n\n## Research coverage\nincome: checked\n\n## Cut, and why");
  fs.writeFileSync(file, text);
  const ev = { version: 1, prep_sha256: sha(fs.readFileSync(file)), area_sha256: sha(fs.readFileSync(path.join(dir, "area.md"))),
    run: { token: "w", session_id: "ws", transcript_sha256: "a".repeat(64), started_at: "2026-10-20T08:00:00Z", finished_at: "2026-10-20T08:30:00Z" },
    sources: [{ url: "https://example.org/r", tool: "WebFetch", call_id: "c1", read_at: "2026-10-20T08:10:00Z", text: "t" }], searches: [], coverage_domains: ["income"] };
  fs.writeFileSync(file.replace(/\.md$/, ".evidence.json"), JSON.stringify(ev));
  fs.writeFileSync(file.replace(/\.md$/, ".review.json"), JSON.stringify({ version: 1, verdict, prep_sha256: ev.prep_sha256, area_sha256: ev.area_sha256, evidence_sha256: sha(fs.readFileSync(file.replace(/\.md$/, ".evidence.json"))), reviewed_at: "2026-10-20T09:00:00Z",
    reviewer: { token: "r", session_id: "rs", transcript_sha256: "b".repeat(64) }, coverage: [{ id: "income", verdict: "pass", reason: "ok", sources: ["https://example.org/r"] },
      { id: "buffer", verdict: "pass", reason: "ok", sources: ["https://example.org/r"] }] }));
};
const SAYS = (w) => `The preparation for this talk is not ready: ${w}.`;

test("a refused preparation: the brief tells the talk to open with one sentence naming the reason in plain words", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep() });
  withDomains(mc, "fail");
  const b = brief(mc, S, work(mc), "2026-10-21");
  assert.match(b, /^## Not prepared$/m);
  assert.ok(b.includes(SAYS("the second check did not pass")), b);
  assert.doesNotMatch(b, /The prepared talk|--from-prep/);
  // A draft says it was not finished; no file at all in an area that names research domains says none was written.
  const d = mission({ "coach/work/prep/2026-10-21.md": prep({ state: "draft" }) });
  assert.ok(brief(d, S, work(d), "2026-10-21").includes(SAYS("it was not finished")));
  const none = mission(); addDomain(none);
  assert.ok(brief(none, S, work(none), "2026-10-21").includes(SAYS("none was written")));
});

test("an area that never prepares gets no sentence; one that prepared before and has nothing for this talk does", () => {
  const never = mission();
  assert.doesNotMatch(brief(never, S, work(never), "2026-10-21"), /Not prepared|is not ready/);
  assert.equal(prepMissing(work(never), "2026-10-21"), null);
  const before = mission({ "coach/work/prep/2026-10-14.md": prep({ talk: "2026-10-14 19:00", prepared: "2026-10-13T08:00:00Z" }) });
  assert.ok(brief(before, S, work(before), "2026-10-21").includes(SAYS("none was written")));
});

test("a ready preparation opens unchanged, with no sentence, and talk evidence prints its routes and sources", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep() });
  withDomains(mc, "pass");
  assert.doesNotMatch(brief(mc, S, work(mc), "2026-10-21"), /Not prepared|is not ready/);
  const o = cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md");
  assert.equal(o.out, `Opened: coach/work/talks/2026-10-21.md. The opening, to send exactly as it is:\n\n${OPENING}`);
  const e = cli(mc, "2026-10-21T17:30:00Z", "talk", "evidence", "work");
  assert.equal(e.code, 0, e.err);
  assert.match(e.out, /Route: a hackathon \(https:\/\/example\.org\/r\)/);
  assert.match(e.out, /^- https:\/\/example\.org\/r \(read 2026-10-20T08:10:00Z, with WebFetch\)$/m);
  assert.match(e.out, /Second check: pass/);
  const j = JSON.parse(cli(mc, "2026-10-21T17:30:00Z", "talk", "evidence", "work", "--json").out);
  assert.equal(j.sources[0].url, "https://example.org/r");
});

test("talk evidence for a talk with no preparation says there is none", () => {
  const mc = mission();
  cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--opening", "How did the week go?");
  const e = cli(mc, "2026-10-21T17:30:00Z", "talk", "evidence", "work");
  assert.match(e.out, /no preparation to show/);
});

test("prepWords gives everyday words for each reason, never the raw one", () => {
  for (const [why, words] of [
    ["there is no such file", "none was written"], ["its STATE is draft, not ready", "it was not finished"],
    ["its independent research review did not pass", "the second check did not pass"],
    ["its research evidence or independent review is missing or unreadable", "the record of what it read, or its second check, is missing"],
    ["its research evidence or review belongs to another preparation", "it changed after it was checked"],
    ['its independent review did not judge the goal "buffer"', "the second check left out a goal this talk serves"],
    ['its independent review does not substantiate goal "buffer"', "the second check did not confirm the research on a goal this talk serves"],
    ["something else entirely", "it did not pass its checks"]]) assert.equal(prepWords(why), words);
});

test("a draft demoted for uncovered adopted goals keeps the failed-review reason", () => {
  const mc = mission({ "coach/work/prep/2026-10-21.md": prep({ state: "draft" }).replace("## Gaps\n", "## Gaps\nIndependent review left these adopted goals uncovered: buffer.\n") });
  assert.equal(prepProblem(readPrep(path.join(mc, "coach/work/prep/2026-10-21.md")), work(mc), new Date("2026-10-21T17:00:00Z")), "its independent research review did not pass");
});

test("the recipe says never to claim how long or how widely research ran, and has the step for a talk that is not prepared", () => {
  const text = read("skill/coach/SKILL.md");
  assert.match(text, /Never claim how long or how widely research ran/);
  assert.match(text, /section "Not prepared"/);
  assert.match(text, /godspeed-coach talk evidence <area>/);
  assert.doesNotMatch(text, /all week|researched for/i);
});

// #359: on 1 November 2026 the weekly Sunday health talk became a talk every two weeks without anyone
// asking, the dropped Sunday was prepared by nothing, and the talk the person started that day opened
// unprepared. prep-due --rhythm-changes finds the change in git and lists the dropped day as well.
// "/dev/null", not os.devNull: git reads it on Windows too, where it refuses "\\.\nul".
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.org", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.org", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (mc, when, ...args) => {
  const r = spawnSync("git", ["-C", mc, ...args], { encoding: "utf8", env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
  assert.equal(r.status, 0, r.stderr);
};
const healthMission = (rhythm = "weekly sunday") => tmpMission({
  "coach/settings.json": JSON.stringify({ timezone: "Europe/Berlin", git_sync: "off" }),
  "coach/health/area.md": area({ RHYTHM: rhythm }),
});
const setRhythm = (mc, rhythm) => { const f = path.join(mc, "coach", "health", "area.md"); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^RHYTHM: .*$/m, `RHYTHM: ${rhythm}`)); };
const drifted = (from = "weekly sunday", to = "every 2 weeks sunday") => {
  const mc = healthMission(from);
  git(mc, "2026-10-01T10:00:00Z", "init", "-q"); git(mc, "2026-10-01T10:00:00Z", "add", "-A"); git(mc, "2026-10-01T10:00:00Z", "commit", "-qm", "start");
  setRhythm(mc, to); git(mc, "2026-11-01T09:00:00Z", "commit", "-qam", "coach: area health RHYTHM");
  return mc;
};
const SAT = new Date("2026-11-07T02:00:00Z");

test("a rhythm change that drops a Sunday: prep-due --rhythm-changes lists that Sunday, and only with the flag", () => {
  const mc = drifted();
  assert.deepEqual(prepDue(mc, S, SAT, 48), [], "unchanged without the option: 8 November is no talk day now");
  const due = prepDue(mc, S, SAT, 48, { rhythmChanges: true });
  assert.equal(due.length, 1, JSON.stringify(due));
  const [e] = due;
  assert.equal(e.date, "2026-11-08");
  assert.equal(e.file, "coach/health/prep/2026-11-08.md");
  assert.equal(e.bridge, true);
  assert.equal(e.next_talk, "2026-11-15");
  assert.deepEqual({ ...e.rhythm_change, commit: e.rhythm_change.commit.length }, { from: "weekly sunday", to: "every 2 weeks sunday", changed: "2026-11-01T09:00:00Z", commit: 7, subject: "coach: area health RHYTHM" });
  // The next week the new rhythm's own talk is due as always, with no bridge.
  const next = prepDue(mc, S, new Date("2026-11-14T02:00:00Z"), 48, { rhythmChanges: true });
  assert.deepEqual(next.map((x) => [x.date, Boolean(x.bridge)]), [["2026-11-15", false]]);
  // The CLI says why the day is listed.
  const c = cli(mc, SAT.toISOString(), "prep-due", "--within-hours", "48", "--rhythm-changes");
  assert.equal(c.code, 0, c.err);
  assert.match(c.out, /^health: Health and fitness, Sunday 2026-11-08 at 19:00 \(Europe\/Berlin\), prepare coach\/health\/prep\/2026-11-08\.md \(not a talk day since the rhythm changed on 2026-11-01 from "weekly sunday" to "every 2 weeks sunday"\)$/);
  assert.equal(cli(mc, SAT.toISOString(), "prep-due", "--within-hours", "48").out, "Nothing to prepare.");
});

test("a bridged Sunday's preparation is what the talk they start that day opens from, and once it is ready nothing is listed", () => {
  const mc = drifted();
  fs.mkdirSync(path.join(mc, "coach", "health", "prep"), { recursive: true });
  fs.writeFileSync(path.join(mc, "coach", "health", "prep", "2026-11-08.md"), prep({ area: "health", talk: "2026-11-08 19:00", prepared: "2026-11-07T01:30:00Z" }));
  assert.deepEqual(prepDue(mc, S, SAT, 48, { rhythmChanges: true }), []);
  const a = readArea(path.join(mc, "coach", "health"));
  assert.equal(prepForBrief(a, "2026-11-08")?.date, "2026-11-08");
  assert.match(cli(mc, "2026-11-08T15:00:00Z", "brief", "health").out, /--from-prep "coach\/health\/prep\/2026-11-08\.md" --shown/);
});

test("a bridged Sunday after a talk that got no reply counts as a talk day: the chat brief opens from its preparation and closes that talk as not held", () => {
  // The owner ruling on #359: a day an unrequested rhythm change dropped is a talk day here, so the
  // ready preparation is used and the unanswered talk of 1 November is replaced, not continued.
  const mc = drifted();
  const unanswered = "TALK: health\nDATE: 2026-11-01\nSTATE: opened\nOPENED: 2026-11-01T18:00:00Z\nFOLLOW-UP: \n\n## What was read\nx\n\n## The opening\nEarlier.\n\n## What you said\n\n## What changed\n\n";
  fs.mkdirSync(path.join(mc, "coach", "health", "talks"), { recursive: true });
  fs.writeFileSync(path.join(mc, "coach", "health", "talks", "2026-11-01.md"), unanswered);
  fs.mkdirSync(path.join(mc, "coach", "health", "prep"), { recursive: true });
  fs.writeFileSync(path.join(mc, "coach", "health", "prep", "2026-11-08.md"), prep({ area: "health", talk: "2026-11-08 19:00", prepared: "2026-11-07T01:30:00Z" }));
  const check = cli(mc, "2026-11-07T02:00:00Z", "prep-check", "health", "--date", "2026-11-08");
  assert.equal(check.code, 0, check.err);
  assert.match(check.out, /^ready: coach\/health\/prep\/2026-11-08\.md, .*\(the rhythm change on 2026-11-01 dropped this day, so it counts as a talk day\)$/);
  const b = cli(mc, "2026-11-08T18:00:00Z", "brief", "health");
  assert.equal(b.code, 0, b.err);
  assert.ok(!b.out.includes("not a talk day"), b.out.split("\n").slice(0, 3).join("\n"));
  assert.match(b.out, /The Health and fitness talk of 2026-11-01 is still open with no reply from them\. Opening today's talk closes it as not held\./);
  assert.match(b.out, /talk open health --godspeed "[^"]+" --from-prep "coach\/health\/prep\/2026-11-08\.md" --shown\./);
  const r = cli(mc, "2026-11-08T18:01:00Z", "talk", "open", "health", "--from-prep", "coach/health/prep/2026-11-08.md", "--shown");
  assert.equal(r.code, 0, r.err);
  assert.ok(record(mc, "2026-11-08", "health").includes(`## The opening\n${OPENING}\n\nYour Health and fitness talk of 2026-11-01 got no reply, so I closed it as not held.\n`));
  assert.match(fs.readFileSync(path.join(mc, "coach", "health", "talks", "2026-11-01.md"), "utf8"), /^STATE: not-held$/m);
  // The next day nothing is reported missed: the talk opened from its preparation.
  assert.equal(cli(mc, "2026-11-09T02:00:00Z", "prep-missed", "--days", "2").out, "No talk opened without its preparation.");
});

test("no bridge without git, from a change that drops no day, and an edit not committed yet counts from when area.md was written", () => {
  const plain = healthMission(); setRhythm(plain, "every 2 weeks sunday");
  assert.deepEqual(prepDue(plain, S, SAT, 48, { rhythmChanges: true }), [], "a folder that is no repository");
  // Fortnightly to weekly drops nothing; 8 November is a talk day of the new rhythm, listed as usual.
  const more = drifted("every 2 weeks sunday", "weekly sunday");
  assert.deepEqual(prepDue(more, S, SAT, 48, { rhythmChanges: true }).map((x) => [x.date, Boolean(x.bridge)]), [["2026-11-08", false]]);
  // Changed on disk on 6 November and never committed (git_sync off): the change counts from then.
  const mc = healthMission();
  git(mc, "2026-10-01T10:00:00Z", "init", "-q"); git(mc, "2026-10-01T10:00:00Z", "add", "-A"); git(mc, "2026-10-01T10:00:00Z", "commit", "-qm", "start");
  setRhythm(mc, "every 2 weeks sunday");
  const changed = new Date("2026-11-06T12:00:00Z");
  fs.utimesSync(path.join(mc, "coach", "health", "area.md"), changed, changed);
  const [e] = prepDue(mc, S, SAT, 48, { rhythmChanges: true });
  assert.equal(e?.date, "2026-11-08");
  assert.deepEqual([e.rhythm_change.commit, e.rhythm_change.from, e.rhythm_change.changed], ["not committed", "weekly sunday", "2026-11-06T12:00:00Z"]);
  // Two weeks on it is still not committed, and the next Sunday the new rhythm left out is not bridged again.
  assert.deepEqual(prepDue(mc, S, new Date("2026-11-21T02:00:00Z"), 48, { rhythmChanges: true }), []);
});

test("an uncommitted rhythm change swept into the talk-open commit keeps its own day, so the dropped Sunday stays dropped", () => {
  // Changed on disk on 6 November, not committed; the talk they open on Sunday 8 November is saved by
  // the coach's sync, whose commit takes area.md along with the talk record.
  const mc = healthMission();
  git(mc, "2026-10-01T10:00:00Z", "init", "-q"); git(mc, "2026-10-01T10:00:00Z", "add", "-A"); git(mc, "2026-10-01T10:00:00Z", "commit", "-qm", "start");
  setRhythm(mc, "every 2 weeks sunday");
  const changed = new Date("2026-11-06T12:00:00Z");
  fs.utimesSync(path.join(mc, "coach", "health", "area.md"), changed, changed);
  assert.equal(cli(mc, "2026-11-08T15:00:00Z", "talk", "open", "health", "--opening", "How was the week?").code, 0);
  git(mc, "2026-11-08T15:01:00Z", "add", "-A"); git(mc, "2026-11-08T15:01:00Z", "commit", "-qm", "coach: health talk opened 2026-11-08");
  const a = readArea(path.join(mc, "coach", "health"));
  const drop = rhythmDrop(mc, a, S.timezone);
  assert.equal(drop?.change.changed, "2026-11-06T12:00:00Z", JSON.stringify(drop?.change));
  assert.equal(drop.change.subject, "coach: health talk opened 2026-11-08");
  assert.equal(drop.dropped("2026-11-08"), true);
  assert.match(cli(mc, "2026-11-09T01:00:00Z", "prep-missed").out, /^health: the Health and fitness talk of 2026-11-08 opened without its preparation \(none was written\); next talk 2026-11-15$/);
  // The area's own `area set` commit is dated by the commit, even when area.md was last written earlier.
  const set = drifted();
  const early = new Date("2026-10-20T12:00:00Z");
  fs.utimesSync(path.join(set, "coach", "health", "area.md"), early, early);
  assert.equal(rhythmDrop(set, readArea(path.join(set, "coach", "health")), S.timezone)?.change.changed, "2026-11-01T09:00:00Z");
});

test("the incident replayed in an area with no preparation yet: the dropped Sunday's brief says it is not prepared, and prep-missed lists it", () => {
  // No research domain and no preparation on file: before, nothing counted this day as due.
  const mc = drifted();
  assert.ok(!fs.existsSync(path.join(mc, "coach", "health", "prep")));
  const b = brief(mc, S, readArea(path.join(mc, "coach", "health")), "2026-11-08", { inChat: true });
  assert.ok(b.includes(SAYS("none was written")), b);
  assert.equal(cli(mc, "2026-11-08T15:00:00Z", "talk", "open", "health", "--opening", "How was the week?").code, 0);
  const j = JSON.parse(cli(mc, "2026-11-09T01:00:00Z", "prep-missed", "--json").out);
  assert.deepEqual(j, [{ area: "health", title: "Health and fitness", date: "2026-11-08", talk: "coach/health/talks/2026-11-08.md", reason: "none was written", next: "2026-11-15" }]);
  // The new rhythm's own talk days in that area stay out of scope as before: nothing prepares them.
  const plain = drifted();
  assert.ok(!brief(plain, S, readArea(path.join(plain, "coach", "health")), "2026-11-15").includes("## Not prepared"));
  assert.equal(cli(plain, "2026-11-15T15:00:00Z", "talk", "open", "health", "--opening", "How was the fortnight?").code, 0);
  assert.equal(cli(plain, "2026-11-16T01:00:00Z", "prep-missed").out, "No talk opened without its preparation.");
});

test("prep-missed lists a talk that opened without its preparation in an area whose talks are prepared ahead", () => {
  const at = "2026-10-21T17:30:00Z";
  const mc = mission(); addDomain(mc);
  assert.equal(cli(mc, "2026-10-21T17:00:00Z", "talk", "open", "work", "--opening", "How did the week go?").code, 0);
  const j = JSON.parse(cli(mc, at, "prep-missed", "--json").out);
  assert.deepEqual(j, [{ area: "work", title: "Work and money", date: "2026-10-21", talk: "coach/work/talks/2026-10-21.md", reason: "none was written", next: "2026-10-28" }]);
  assert.equal(cli(mc, at, "prep-missed").out, "work: the Work and money talk of 2026-10-21 opened without its preparation (none was written); next talk 2026-10-28");
  // Two days later it is out of the default window.
  assert.equal(cli(mc, "2026-10-23T08:00:00Z", "prep-missed").out, "No talk opened without its preparation.");
  // A talk opened from its preparation is not listed, nor one in an area that never prepares.
  const ready = mission({ "coach/work/prep/2026-10-21.md": prep() }); withDomains(ready, "pass");
  assert.equal(cli(ready, "2026-10-21T17:00:00Z", "talk", "open", "work", "--from-prep", "coach/work/prep/2026-10-21.md").code, 0);
  assert.equal(cli(ready, at, "prep-missed").out, "No talk opened without its preparation.");
  const never = mission();
  cli(never, "2026-10-21T17:00:00Z", "talk", "open", "work", "--opening", "How did the week go?");
  assert.equal(cli(never, at, "prep-missed").out, "No talk opened without its preparation.");
  assert.equal(cli(never, at, "prep-missed", "--days", "soon").code, 1);
});

test("prep-missed leaves out a talk they started on a day nothing was to be prepared for, and lists a dropped day's", () => {
  // Friday 23 October is no talk day and the next talk is five days away with no preparation yet.
  const off = mission(); addDomain(off);
  assert.equal(cli(off, "2026-10-23T17:00:00Z", "talk", "open", "work", "--opening", "How is it going?").code, 0);
  assert.equal(cli(off, "2026-10-24T01:00:00Z", "prep-missed").out, "No talk opened without its preparation.");
  // A preparation for that day that was there and refused still counts.
  fs.mkdirSync(path.join(off, "coach", "work", "prep"), { recursive: true });
  fs.writeFileSync(path.join(off, "coach", "work", "prep", "2026-10-23.md"), prep({ state: "draft" }));
  assert.match(cli(off, "2026-10-24T01:00:00Z", "prep-missed").out, /^work: the Work and money talk of 2026-10-23 opened without its preparation/);
  // The Sunday a rhythm change dropped was to be prepared: a talk opened that day without it is listed.
  const mc = drifted();
  const f = path.join(mc, "coach", "health", "area.md");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("\nLIMIT:", "\nRESEARCH DOMAIN: fitness | training\nLIMIT:"));
  assert.equal(cli(mc, "2026-11-08T15:00:00Z", "talk", "open", "health", "--opening", "How was the week?").code, 0);
  assert.match(cli(mc, "2026-11-09T01:00:00Z", "prep-missed").out, /^health: the Health and fitness talk of 2026-11-08 opened without its preparation/);
});

// #415: a rhythm change made on purpose with `area set` drops no talk day. Its commit carries the same
// subject as the unasked change of drifted(); only the record `area set` writes tells them apart.
const askedFor = ({ commit = true } = {}) => {
  const mc = healthMission();
  git(mc, "2026-10-01T10:00:00Z", "init", "-q"); git(mc, "2026-10-01T10:00:00Z", "add", "-A"); git(mc, "2026-10-01T10:00:00Z", "commit", "-qm", "start");
  const r = cli(mc, "2026-11-01T09:00:00Z", "area", "set", "health", "RHYTHM", "every", "2", "weeks", "sunday");
  assert.equal(r.code, 0, r.err);
  if (commit) { git(mc, "2026-11-01T09:00:00Z", "add", "-A"); git(mc, "2026-11-01T09:00:00Z", "commit", "-qm", "coach: area health RHYTHM"); }
  return mc;
};
const health = (mc) => readArea(path.join(mc, "coach", "health"));

test("a rhythm change made with area set: the dropped Sunday is not prepared, and prep-check says why", () => {
  const mc = askedFor();
  assert.equal(fs.readFileSync(path.join(mc, "coach", "health", "rhythm-set.md"), "utf8"), "FROM: weekly sunday\nTO: every 2 weeks sunday\n");
  assert.deepEqual(prepDue(mc, S, SAT, 48, { rhythmChanges: true }), []);
  const j = JSON.parse(cli(mc, SAT.toISOString(), "prep-check", "health", "--date", "2026-11-08", "--json").out);
  assert.equal(j.talk_day, false);
  assert.ok(!("bridge" in j), JSON.stringify(j));
  assert.equal(j.rhythm_change.deliberate, true);
  assert.match(cli(mc, SAT.toISOString(), "prep-check", "health", "--date", "2026-11-08").out, /\(the rhythm change on 2026-11-01 from "weekly sunday" to "every 2 weeks sunday" was asked for, so this day is not a talk day and is not prepared\)$/);
  // Setting the same rhythm again records nothing new.
  fs.rmSync(path.join(mc, "coach", "health", "rhythm-set.md"));
  assert.equal(cli(mc, "2026-11-02T09:00:00Z", "area", "set", "health", "RHYTHM", "every", "2", "weeks", "sunday").code, 0);
  assert.ok(!fs.existsSync(path.join(mc, "coach", "health", "rhythm-set.md")));
});

test("a rhythm change made with area set: the talk they ask for on the dropped Sunday continues the unanswered one and opens nothing from a preparation", () => {
  const mc = askedFor();
  const unanswered = "TALK: health\nDATE: 2026-11-01\nSTATE: opened\nOPENED: 2026-11-01T18:00:00Z\nFOLLOW-UP: \n\n## What was read\nx\n\n## The opening\nEarlier.\n\n## What you said\n\n## What changed\n\n";
  fs.mkdirSync(path.join(mc, "coach", "health", "talks"), { recursive: true });
  fs.writeFileSync(path.join(mc, "coach", "health", "talks", "2026-11-01.md"), unanswered);
  fs.mkdirSync(path.join(mc, "coach", "health", "prep"), { recursive: true });
  fs.writeFileSync(path.join(mc, "coach", "health", "prep", "2026-11-08.md"), prep({ area: "health", talk: "2026-11-08 19:00", prepared: "2026-11-07T01:30:00Z" }));
  const b = cli(mc, "2026-11-08T18:00:00Z", "brief", "health");
  assert.equal(b.code, 0, b.err);
  assert.match(b.out, /The Health and fitness talk of 2026-11-01 is still open and today is not a talk day of this area: continue that talk/);
  assert.ok(!b.out.includes("--from-prep"), b.out.split("\n").slice(0, 4).join("\n"));
  const r = cli(mc, "2026-11-08T18:01:00Z", "talk", "open", "health", "--from-prep", "coach/health/prep/2026-11-08.md", "--shown");
  assert.equal(r.code, 0, r.err);
  assert.ok(!record(mc, "2026-11-08", "health").includes("closed it as not held"));
  assert.match(fs.readFileSync(path.join(mc, "coach", "health", "talks", "2026-11-01.md"), "utf8"), /^STATE: opened$/m);
  const late = askedFor();
  assert.equal(cli(late, "2026-11-08T15:00:00Z", "talk", "open", "health", "--opening", "How was the week?").code, 0);
  assert.equal(cli(late, "2026-11-09T02:00:00Z", "prep-missed", "--days", "2").out, "No talk opened without its preparation.");
});

test("a rhythm change made with area set: the earlier talk is continued until the new rhythm's first talk, which is prepared as on main", () => {
  const mc = askedFor();
  const a = health(mc);
  assert.equal(countsAsTalkDay(mc, a, "2026-11-08", S.timezone), false);
  fs.mkdirSync(path.join(mc, "coach", "health", "talks"), { recursive: true });
  fs.writeFileSync(path.join(mc, "coach", "health", "talks", "2026-11-01.md"), "TALK: health\nDATE: 2026-11-01\nSTATE: opened\nOPENED: 2026-11-01T18:00:00Z\n\n## The opening\nEarlier.\n");
  assert.equal(continuingTalkDay(a, "2026-11-08", { mcDir: mc, tz: S.timezone }), "2026-11-01");
  assert.equal(countsAsTalkDay(mc, a, "2026-11-15", S.timezone), true);
  assert.deepEqual(prepDue(mc, S, new Date("2026-11-14T02:00:00Z"), 48, { rhythmChanges: true }).map((x) => [x.date, Boolean(x.bridge)]), [["2026-11-15", false]]);
});

test("a rhythm change made with area set and not committed yet (git_sync off) is deliberate too", () => {
  const mc = askedFor({ commit: false });
  const changed = new Date("2026-11-06T12:00:00Z");
  fs.utimesSync(path.join(mc, "coach", "health", "area.md"), changed, changed);
  assert.equal(rhythmDrop(mc, health(mc), S.timezone)?.change.deliberate, true);
  assert.deepEqual(prepDue(mc, S, SAT, 48, { rhythmChanges: true }), []);
});

test("a rhythm set twice with area set is deliberate, whether the sets are committed apart, together or not at all", () => {
  const setTwice = (commits) => {
    const mc = healthMission();
    git(mc, "2026-10-01T10:00:00Z", "init", "-q"); git(mc, "2026-10-01T10:00:00Z", "add", "-A"); git(mc, "2026-10-01T10:00:00Z", "commit", "-qm", "start");
    const commit = () => { git(mc, "2026-11-01T09:00:00Z", "add", "-A"); git(mc, "2026-11-01T09:00:00Z", "commit", "-qm", "coach: area health RHYTHM"); };
    assert.equal(cli(mc, "2026-11-01T09:00:00Z", "area", "set", "health", "RHYTHM", "every", "3", "weeks", "sunday").code, 0);
    if (commits === "each") commit();
    assert.equal(cli(mc, "2026-11-01T09:01:00Z", "area", "set", "health", "RHYTHM", "every", "2", "weeks", "sunday").code, 0);
    if (commits !== "none") commit();
    const changed = new Date("2026-11-01T09:01:00Z");
    fs.utimesSync(path.join(mc, "coach", "health", "area.md"), changed, changed);
    return mc;
  };
  for (const [commits, from] of [["none", "weekly sunday"], ["once", "weekly sunday"], ["each", "every 3 weeks sunday"]]) {
    const mc = setTwice(commits);
    assert.equal(fs.readFileSync(path.join(mc, "coach", "health", "rhythm-set.md"), "utf8"), `FROM: ${from}\nTO: every 2 weeks sunday\n`, commits);
    assert.equal(rhythmDrop(mc, health(mc), S.timezone)?.change.deliberate, true, commits);
    assert.deepEqual(prepDue(mc, S, SAT, 48, { rhythmChanges: true }), [], commits);
  }
});

test("a rhythm change whose origin is unknown is bridged as before, also when area set made only part of it", () => {
  // area set made it fortnightly and a hand edit then made it every three weeks, nothing committed:
  // the change from weekly to every three weeks is not what the record says.
  const mc = askedFor({ commit: false });
  setRhythm(mc, "every 3 weeks sunday");
  const changed = new Date("2026-11-06T12:00:00Z");
  fs.utimesSync(path.join(mc, "coach", "health", "area.md"), changed, changed);
  const change = rhythmDrop(mc, health(mc), S.timezone).change;
  assert.equal("deliberate" in change, false, JSON.stringify(change));
  assert.deepEqual(prepDue(mc, S, SAT, 48, { rhythmChanges: true }).map((x) => [x.date, x.bridge]), [["2026-11-08", true]]);
  const unasked = drifted();
  assert.equal("deliberate" in rhythmDrop(unasked, health(unasked), S.timezone).change, false);
});

test("an unprepared brief says its research sections are not a reviewed preparation", () => {
  const none = mission(); addDomain(none);
  const b = brief(none, S, work(none), "2026-10-21");
  assert.ok(b.includes(SAYS("none was written")), b);
  assert.ok(b.includes("Anything from the research sections below is the nightly goal research as it stands, not a reviewed preparation: when you use it, say its date, and never present it as this week's research result or say the research found nothing useful."), b);
});

test("talk evidence for a talk with no preparation of its own shows the newest reviewed one, with its date", () => {
  const fallback = (edit) => {
    const mc = mission({ "coach/work/prep/2026-10-21.md": prep() });
    withDomains(mc, "pass");
    edit?.(mc);
    // A RHYTHM change breaks the seal that lets the 21 October preparation open a talk, not its review.
    const f = path.join(mc, "coach", "work", "area.md");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^RHYTHM: .*$/m, "RHYTHM: weekly wednesday"));
    assert.equal(cli(mc, "2026-10-28T17:00:00Z", "talk", "open", "work", "--opening", "How did the week go?").code, 0);
    return mc;
  };
  const mc = fallback();
  const e = cli(mc, "2026-10-28T17:30:00Z", "talk", "evidence", "work");
  assert.equal(e.code, 0, e.err);
  assert.match(e.out, /^This talk has no preparation of its own\. The newest reviewed preparation of the Work and money talk is from 2026-10-21: say that date when you use it, and never call it this week's research\.$/m);
  assert.match(e.out, /Route: a hackathon \(https:\/\/example\.org\/r\)/);
  assert.match(e.out, /A search that found no new study means no new study, not that nothing is useful: answer from the routes, rejected routes and coverage above\.$/);
  const j = JSON.parse(cli(mc, "2026-10-28T17:30:00Z", "talk", "evidence", "work", "--json").out);
  assert.deepEqual([j.fallback, j.date, j.prep], [true, "2026-10-21", "coach/work/prep/2026-10-21.md"]);
  // A failed review, or a file changed after its review, is no reviewed preparation.
  const failed = fallback((m) => { const r = path.join(m, "coach", "work", "prep", "2026-10-21.review.json"); fs.writeFileSync(r, fs.readFileSync(r, "utf8").replace('"verdict":"pass"', '"verdict":"fail"')); });
  assert.match(cli(failed, "2026-10-28T17:30:00Z", "talk", "evidence", "work").out, /no preparation to show/);
  const edited = fallback((m) => fs.appendFileSync(path.join(m, "coach", "work", "prep", "2026-10-21.md"), "\nA line added after the review.\n"));
  assert.match(cli(edited, "2026-10-28T17:30:00Z", "talk", "evidence", "work").out, /no preparation to show/);
  // A passing review is not enough: without its reading receipts, or reviewed by the run that wrote it, the gate refuses it.
  const noEvidence = fallback((m) => fs.rmSync(path.join(m, "coach", "work", "prep", "2026-10-21.evidence.json")));
  assert.match(cli(noEvidence, "2026-10-28T17:30:00Z", "talk", "evidence", "work").out, /no preparation to show/);
  const selfReviewed = fallback((m) => { const r = path.join(m, "coach", "work", "prep", "2026-10-21.review.json"); fs.writeFileSync(r, fs.readFileSync(r, "utf8").replace('"session_id":"rs"', '"session_id":"ws"')); });
  assert.match(cli(selfReviewed, "2026-10-28T17:30:00Z", "talk", "evidence", "work").out, /no preparation to show/);
});

test("the recipe: an unprepared talk dates the goal research, and a follow-up keeps no new study apart from nothing useful", () => {
  const text = read("skill/coach/SKILL.md");
  const opening = text.split("## Opening a talk")[1].split("## Continuing a talk")[0];
  assert.match(opening, /0\. If the brief has a section "Not prepared".* The brief's research sections are then the nightly goal research as it stands, not a reviewed preparation: when you use one, say its date, and never present it as this week's research result or say the research found nothing useful\. 1\./);
  const continuing = text.split("## Continuing a talk")[1].split("## Closing a talk")[0];
  assert.match(continuing, /When it names an earlier preparation, the talk has none of its own: give that preparation's date with anything you take from it\. A search that found no new study means no new study, not that nothing is useful: answer from its routes, rejected routes and coverage\./);
});
