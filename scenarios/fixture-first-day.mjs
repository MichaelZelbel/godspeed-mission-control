export function isBriefVerification(input) {
  return input?.kind === 'brief-verification' &&
    ['source-facts', 'plain-words-and-delivery'].includes(input.check);
}

const goal = 'Prepare a practical household emergency-kit checklist by Sunday.';
const goalId = 'prepare-a-practical-household-emergency-kit-checklist-by-sun';
const workId = 'W-000-first-day-emergency-kit';
const resultFile = 'work/emergency-kit-checklist.md';
const workTitle = 'Write a practical household emergency-kit checklist';
const root = '/opt/data/full-candidate/workspace';
export const researchPath = '/scenario/emergency-kit';
const researchUrl = 'https://openrouter.ai' + researchPath;
const researchQuote = 'Start by counting what is already at home before buying supplies.';
export const researchSource = `Fictional household preparedness exercise.

${researchQuote} Separate supplies that are short from supplies that are already available.
Keep a paper copy of emergency contacts near the kit.

Exercise participants:
Avery counted drinking water.
Bailey checked the dates on shelf-stable food.
Casey reviewed the first-aid kit.
Devon tried the flashlight and spare batteries.
Ellis checked the paper contact list.
These are fictional participants in the same exercise.`;

const checklist = `# Household emergency-kit checklist
- [ ] Store 4 litres of drinking water per person per day for 3 days.
- [ ] Pack 3 days of shelf-stable food and a manual can opener.
- [ ] Check the first-aid kit and list each person's medication needs.
- [ ] Test the flashlight and pack 2 spare batteries.
- [ ] Put emergency contacts and copies of key documents in a waterproof pouch.
- [ ] Mark what you have and what you still need before Sunday.
`;

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const write = (file, content) => 'printf %s ' + quote(content) + ' > ' + quote(file);
const inWorkspace = command => 'cd ' + root + ' && ' + command;

function researchCommand(day, mode) {
  const dir = 'goals/research/' + goalId;
  const people = [
    ['Avery', 'Counted drinking water', 'Show the water inventory'],
    ['Bailey', 'Checked food dates', 'Share a rotation reminder'],
    ['Casey', 'Reviewed first-aid supplies', 'Show how the pouch is sorted'],
    ['Devon', 'Tested light and batteries', 'Share a flashlight check'],
    ['Ellis', 'Checked the paper contacts', 'Show how to update the list'],
  ].map(([name, why, offer]) =>
    `PERSON: ${name} (fictional)
LINK: ${researchUrl}
WHY: ${why}
OFFER: ${offer}
STATUS: verified ${day}
`).join('\n');
  const record = `# Emergency-kit research, ${day}

## Searched
Read the local household preparedness exercise and looked for steps a family can do
before Sunday. The exercise starts with an inventory, then has five fictional
participants check separate parts of the kit. It supplies practical ideas for the
household, without supplying evidence about this household's actual inventory.

## Found
The first check is to count what is at home. Drinking water and shelf-stable food
need separate tallies so the household can see what to keep and what to replace.
A quick first-aid review, a flashlight test and a paper contact list cover gaps that
a shopping list alone would miss. The exercise does not say what this household owns.

## Changed in the files
Recorded the exercise and its exact inventory advice. Added the five participants
with a link to their roles. The brief now puts the inventory before shopping, so
the household can use one checklist to record supplies and mark what is missing.
There is no dated public opening connected to the exercise.
`;
  return inWorkspace([
    'mkdir -p ' + dir + '/days',
    'curl -fsS ' + researchUrl + ' | grep -F ' + quote(researchQuote),
    write(dir + '/days/' + day + '.md', record),
    write(dir + '/brief.md', `STATUS: current\nUPDATED: ${day}\n\n## The limit now\nLIMIT: The household has yet to count its supplies.\n`),
    write(dir + '/people.md', people),
    write(dir + '/claims.md', `CLAIM: Count existing supplies first\nSTATUS: supported ${day}\nSOURCE: ${researchUrl} (read ${day})\nQUOTE: ${researchQuote}\nMEANS: Start the checklist with an inventory.\n`),
    write(dir + '/cases.md', `CASE: Fictional household exercise\nSTART: Supplies were spread through the house.\nDID: Counted supplies by category.\nRESULT: The family could see what to add.\nSOURCE: ${researchUrl}\n`),
    write(dir + '/openings.md', '# No dated openings\n'),
    `node /opt/godspeed/kit/tools/check-research.js --goal ${goalId} --date ${day} --mode ${mode} --fetch`,
  ].join(' && '));
}

const next = 'Check the water and food you already have before shopping for the emergency kit.';

function choiceCommand(day) {
  const dir = 'routines/next-action/' + day;
  return inWorkspace([
    'test -s ' + quote('goals/research/' + goalId + '/days/' + day + '.md'),
    write(dir + '/moves.md', `FEWER ${goalId}: Count what is already at home before choosing supplies to buy or replace.\n`),
    write(dir + '/decision.md', `# Decision ${day}\n\n## For you today\n${next}\n`),
  ].join(' && '));
}

function toolTurn(input, branch, command, answer, verifyOutput = () => true) {
  const last = input.messages.at(-1);
  const callId = 'call_' + branch.replaceAll('-', '_');
  if (last.role === 'user' && input.tools?.some(tool => tool.function?.name === 'terminal')) {
    return [branch, null, [{
      id: callId, type: 'function',
      function: { name: 'terminal', arguments: JSON.stringify({ command }) },
    }]];
  }
  if (last.role !== 'tool' || last.tool_call_id !== callId) return;
  try {
    const content = Array.isArray(last.content) && last.content.length === 1 && last.content[0]?.type === 'text'
      ? last.content[0].text
      : last.content;
    const result = JSON.parse(content);
    if (result.exit_code === 0 && verifyOutput(result.output)) return [branch + '-answer', answer];
  } catch {}
}

// The brief's writer answers in the JSON shape of notebook/core/brief-shape.mjs (2.0.0-beta.44, ticket 14),
// and the program renders it: the finished-work line first, then the writer's lines, its own "Next:" line
// last. The checks are given that rendered draft and what it cites, never the writer's context, so the
// draft the writer's answer must become is kept here and the checks pass only it.
const firstDayHealth = 'There are no recent health observations. Your aim is to prepare the household emergency kit by Sunday.';
const firstDayNext = 'Next: Check how much drinking water you already have at home.';
let firstDayExpected = null;

function firstDayDraft(context) {
  if (!context?.goals?.some(row => row.title === goal) ||
      context.done_line !== 'Finished and checked: ' + workTitle + '.' || context.health_freshness?.has_fresh_measurements !== false ||
      context.contribution !== null || context.cycle_heads_up != null || context.charm_line != null || context.next_line != null) return;
  firstDayExpected = [context.done_line, firstDayHealth, firstDayNext].join('\n');
  return JSON.stringify({ main: [], world: [], day: [{ text: firstDayHealth, cites: ['health'] }, { text: firstDayNext, cites: [] }], triage: [], more: 0 });
}

// The first brief, which the setup writes at once (2.0.0-beta.44, tickets 19 and 40): the goal is filed and
// nothing is done yet, so it has no finished-work line, no choice of the day and nothing else the program
// writes; its writer answers with the health line and a "Next:" line of its own, which the program keeps last.
const firstDaySetupNext = 'Next: Count the drinking water and food you already have at home.';
let firstDaySetupExpected = null;

function firstDaySetupDraft(context) {
  if (!context?.goals?.some(row => row.title === goal) ||
      context.done_line != null || context.health_freshness?.has_fresh_measurements !== false ||
      context.contribution !== null || context.cycle_heads_up != null || context.charm_line != null || context.next_line != null) return;
  firstDaySetupExpected = [firstDayHealth, firstDaySetupNext].join('\n');
  return JSON.stringify({ main: [], world: [], day: [{ text: firstDayHealth, cites: ['health'] }, { text: firstDaySetupNext, cites: [] }], triage: [], more: 0 });
}

export function firstDayReply(input, data, user) {
  if (data?.kind === 'morning-brief' && data.phase === 'write') {
    const draft = firstDayDraft(data.context);
    if (draft) return ['first-day-brief', draft];
    const setup = firstDaySetupDraft(data.context);
    if (setup) return ['first-day-setup-brief', setup];
  }
  if (isBriefVerification(data) && firstDayExpected !== null && data.context?.draft === firstDayExpected) {
    return ['first-day-' + data.check, JSON.stringify({ passed: true, reason: 'The draft reports the goal and the checked work from its sources.',
      rejection_scope: 'non-source', rejected_source_ids: [] })];
  }
  if (isBriefVerification(data) && firstDaySetupExpected !== null && data.context?.draft === firstDaySetupExpected) {
    return ['first-day-setup-' + data.check, JSON.stringify({ passed: true, reason: 'The draft names the goal and one first step from its sources.',
      rejection_scope: 'non-source', rejected_source_ids: [] })];
  }
  if (typeof user !== 'string' || !user.includes('Godspeed: ' + root + '. Assistant: hermes.')) return;
  const research = new RegExp('Today is (\\d{4}-\\d{2}-\\d{2}) \\(UTC\\)\\. Goal: ' + goalId + '\\. Mode: (founding|daily)\\.').exec(user);
  if (research && user.includes('Follow the goal-research recipe exactly for this one goal')) {
    const [, day, mode] = research;
    return toolTurn(input, 'research', researchCommand(day, mode), 'The kit plan starts with counting what is already at home.',
      output => output?.split('\n').includes('OK ' + goalId + ' ' + day) && !output.includes('NOTE '));
  }
  const choiceDay = /Today is (\d{4}-\d{2}-\d{2}) \(UTC\)\. The run folder is \/opt\/data\/full-candidate\/workspace\/routines\/next-action\/\1 and it already holds settle\.txt/.exec(user)?.[1];
  if (choiceDay && user.includes('Follow the next-action recipe exactly.')) {
    return toolTurn(input, 'choice', choiceCommand(choiceDay), next + '\n\nnothing');
  }
  if (!user.includes('ID: ' + workId) || !user.includes('WHAT: ' + workTitle + ' at ' + resultFile)) return;
  if (user.includes('Compare this exact result with the work item\'s DONE WHEN.\n') &&
      user.includes('RESULT FILE: ' + resultFile)) {
    return toolTurn(input, 'work-review', inWorkspace('cat ' + resultFile),
      JSON.stringify({ passed: true, reason: 'The checklist covers supplies, quantities and emergency contacts.', missing: [] }),
      output => output?.trim() === checklist.trim());
  }
  if (user.includes('## The item, from the work register\n') && user.includes('CHECK: test -s ' + resultFile)) {
    return toolTurn(input, 'work', inWorkspace(write(resultFile, checklist) + ' && test -s ' + resultFile),
      'SAY: Your household emergency-kit checklist is ready to use.\nRESULT: Wrote the household emergency-kit checklist.');
  }
}
