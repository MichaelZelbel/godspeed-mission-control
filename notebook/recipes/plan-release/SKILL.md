---
name: plan-release
description: Use when someone asks to plan, scope or prepare the next release, version or round of work on something they develop, or asks which bugs and requests to take on next.
---

# Plan a release

## 1. Find the project

Match the name the person used to the projects and repositories they work on. Ask which project they mean only if no project fits or more than one fits.

## 2. Look before choosing

Find the newest public release or deployed version and see what merged since it. Read open issues and pull requests, including their labels and how old they are. Look for failing or switched-off checks on the main line and read what the last plan left out. Use read-only commands during planning. Wait for the person's explicit yes to the plan in step 7 before filing issues, adding labels or changing anything.

## 3. Choose what fits

Start with what is wrong for users, using bug reports, failing checks and unfinished work. Next take up what the person found themselves. Then consider features if there is room. Stop when the release fills one sitting of trying it out.

## 4. Write the plan

State the problem, the expected result and how to measure it after release with a number or an observable check. Say what the release leaves out.

## 5. Cut the plan into pieces

Each piece does one thing that can be tested on its own and has one to three checkable results. Give it a title and name the one program (repository) it changes. Split work that needs two programs into one piece per program. On every piece write `Waits for:` followed by the title of the prerequisite piece or `none`. For work across programs, name the prerequisite on the dependent piece.

Each piece fits one pull request a reviewer can read whole. That can still be several hundred lines.

## 6. Check that each feature can be built and proved

Include a feature only when you can fill both lines:

- `Built with:` Name the concrete source of its data or the service it uses.
- `Proved by:` Name the test or check that proves it works.

If either line is missing, leave the feature out and say why in one sentence. For bug pieces write `Type: bug.` Decide how to build each piece from the project you inspected and write the reason in the plan. Never ask the person to decide about files, libraries or sync.

## 7. Ask the person

Show the plan in one message in everyday words. Use one sentence for what the release is, a numbered list of what changes for its users, one line on what waits, the cost, and the version. End with “Shall I start it?” Then stop and wait for an explicit yes to that plan. Silence, an unclear reply or a request to revise the plan leaves it unapproved. Show any revised plan and ask again.

## 8. File the approved pieces

Only after the person explicitly says yes, file each piece as an issue in its program's tracker. For GitHub use the person's existing `gh` access and target the named repository with `gh issue create --repo`. Put everything a builder needs into the issue itself: the problem, why it matters, the expected outcome, what must stay unchanged, and how the reviewer can see it is done. Carry over the repository, the waits-for line and the feature lines or bug type. Where possible, file prerequisites first so you can link to them from the dependent issues.

Learns from public work under the MIT license: Matt Pocock's to-spec and to-tickets skills, and the plan, split and triage steps of the Archon software factory pack.
