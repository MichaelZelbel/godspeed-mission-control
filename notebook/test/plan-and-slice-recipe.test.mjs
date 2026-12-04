import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r', '');
const recipe = read('../recipes/plan-release/SKILL.md');

test('plan-release ships as a known portable recipe and describes when to use it', () => {
  assert.match(recipe, /^---\nname: plan-release\ndescription: /);
  const description = recipe.match(/^description: (.+)$/m)[1];
  assert.ok(description.length < 1024);
  assert.match(description, /plan, scope or prepare the next release, version or round of work/);
  assert.match(description, /which bugs and requests to take on next/);
  assert.doesNotMatch(recipe, /owner-specific-name|employer|srv\d|C:\/|godspeed (?:memory|prompts|due|goals|work)\b|godspeed-headache|mc-attention/);
  assert.doesNotMatch(recipe, /[\u2013\u2014]/);

  const inventory = JSON.parse(read('../data/recipe-inventory.json'));
  assert.equal(inventory.find(entry => entry.name === 'plan-release')?.classification, 'source only');
  const revisions = JSON.parse(read('../data/recipe-revisions.json'));
  const digest = createHash('sha256').update(recipe).digest('hex');
  assert.ok(revisions['plan-release/SKILL.md']?.includes(digest), 'plan-release ships a known revision');
});

test('plan-release states all eight planning rules in order and ends with the credit', () => {
  const [, ...steps] = recipe.split(/^## (?=\d+\. )/m);
  const rules = [
    [/name the person used/, /only if no project fits or more than one fits/],
    [/newest public release or deployed version/, /what merged since it/, /open issues and pull requests/, /labels and how old they are/, /failing or switched-off checks on the main line/, /what the last plan left out/],
    [/Start with what is wrong for users, using bug reports, failing checks and unfinished work/, /Next take up what the person found themselves/, /Then consider features if there is room/, /one sitting of trying it out/],
    [/the problem, the expected result/, /measure it after release with a number or an observable check/, /what the release leaves out/],
    [/one thing that can be tested on its own/, /one to three checkable results/, /one program \(repository\)/, /two programs into one piece per program/, /On every piece write `Waits for:`/, /title of the prerequisite piece or `none`/, /prerequisite on the dependent piece/, /one pull request a reviewer can read whole/, /several hundred lines/],
    [/only when you can fill both lines/, /`Built with:` Name the concrete source of its data or the service/, /`Proved by:` Name the test or check/, /leave the feature out and say why in one sentence/, /`Type: bug\.`/, /write the reason in the plan/, /Never ask the person to decide about files, libraries or sync/],
    [/one message in everyday words/, /one sentence for what the release is/, /numbered list of what changes for its users/, /one line on what waits, the cost, and the version/, /Shall I start it\?/],
    [/file each piece as an issue in its program's tracker/, /the problem, why it matters, the expected outcome, what must stay unchanged, and how the reviewer can see it is done/],
  ];

  assert.deepEqual(steps.map(step => Number(step.split('.')[0])), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const [index, patterns] of rules.entries()) {
    for (const pattern of patterns) {
      assert.match(steps[index], pattern, `Step ${index + 1} must cover ${pattern}`);
    }
  }

  assert.equal(recipe.trimEnd().split('\n').at(-1),
    "Learns from public work under the MIT license: Matt Pocock's to-spec and to-tickets skills, and the plan, split and triage steps of the Archon software factory pack.");
});

test('plan-release waits for explicit approval of the shown plan before any tracker writes', () => {
  const [planning, filing] = recipe.split('## 8. File the approved pieces');
  assert.match(planning, /Use read-only commands during planning/);
  assert.match(planning, /Wait for the person's explicit yes to the plan in step 7 before filing issues, adding labels or changing anything/);
  assert.match(planning, /Then stop and wait for an explicit yes to that plan/);
  assert.match(planning, /Silence, an unclear reply or a request to revise the plan leaves it unapproved/);
  assert.match(planning, /Show any revised plan and ask again/);
  assert.doesNotMatch(planning, /\bgh issue create\b/);
  assert.match(filing.trimStart(), /^Only after the person explicitly says yes, file each piece/);
  assert.match(filing, /`gh issue create --repo`/);
});
