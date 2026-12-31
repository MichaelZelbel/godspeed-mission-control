---
name: working-copy
description: Work on one of the person's coding projects without disturbing the copy they have open. Make the working copy with mc-worktree, say where it is, and let it go only when the work is provably saved. Use this whenever a job needs a second copy of a project, and before running git worktree yourself.
---

## What this is

A coding project of theirs is a folder in `dev/`, and that folder is the one they have open. When
a job needs to check out another branch, or run a build that rewrites files, it needs a copy, not
their copy.

Git makes that copy, and it used to make it next to the project. On one computer that left 160 of
them in `dev/`, 11 with unsaved changes in them, mixed in with the projects, the video folders and
the scratch directories, and nobody could tell which directory was a project and which was left
over from a job that finished months ago. So the copies now live in one place of their own, and
one program owns them.

**Never run `git worktree add` yourself.** Use the program. It puts the copy outside `dev/`,
groups it under the project it came from, writes down which job owns it, and is the only thing
that knows when the copy may be let go.

## Making one

```
mc-worktree new --repo dev/<project> --name <short-name> --owner work:<ID>
```

`--owner work:<ID>` is the item on the work register this job is doing. For a session the person
is sitting in, use `--owner session:<who>` instead. The first line of the answer is the full path
of the copy; everything you do for this job happens in there.

Say that path to the person once, in plain words, so they can open the same copy later:
"I am working in a copy of menerio at <path>." If the program cannot write its own record it says
so and keeps the copy anyway. Pass that sentence on: a copy nobody can find again is the one
failure here that costs real work.

To see the copies that are open, `mc-worktree list`.

## Letting one go

When the job is finished and its result is saved:

```
mc-worktree done <path>
```

The program decides, not you. It releases the copy only when the job that owns it is finished,
Git has nothing in flight and no lock there, there is no file change of any kind (untracked and
ignored files included), and the exact commit the copy is on can be fetched again from a remote it
reads in that same run or from a bundle Git has just verified. If any of that is not true, the
copy keeps every file and the answer says where it is and what stopped it. Read that answer out to
the person rather than working around it: it is usually telling them that something in there
exists nowhere else.

Pass `--bundle <file>` when the work is on this computer only and you have saved a verified
bundle of it. Never push to a remote to make a copy releasable unless the person asked for the
push.

The branch and the commits always stay. Releasing a copy removes the directory, nothing else.

## What you never do

- Never delete a working copy by hand, with `rm`, `git worktree remove --force`, or anything else.
  If the program is keeping one, it has a reason, and the reason is in its answer.
- Never touch a project in `dev/`, a clone, or a copy the person made themselves. Those are
  theirs. The program only ever owns the copies it made.
- Never assume an ignored folder is expendable. Installed dependencies are ignored by Git and are
  still a day of somebody's bandwidth.

## Tidying up the projects folder

If their `dev/` already holds old worktrees from before this, start with the look, which writes
nothing:

```
mc-worktree preview
```

It lists the registered worktrees in `dev/`, says which could be moved, and flags the ones with
unsaved work or with commits no remote has. Show the person that list and let them pick. Then,
for exactly the paths they named:

```
mc-worktree plan <path> [<path>...] --backup <folder>
mc-worktree move --plan <id>
```

The plan writes down the approval and backs up anything unsaved first. The move checks that
nothing has changed since they approved it, keeps the branch, the commit, the staged files, the
working files and the ignored files, and prints the one command that puts it back. Anything it
would not move is named with the reason and left exactly where it is.

Never run the plan or the move for a path the person did not name.
