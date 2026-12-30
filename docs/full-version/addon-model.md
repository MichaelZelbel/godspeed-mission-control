# One model connection for add-ons

An add-on asks Godspeed Mission Control for an answer through `godspeed-model`.
It does not need a second AI subscription or a copy of the user's credentials.

The command reads the installation's verified assistant connection on every call.
With Hermes, it uses the main provider and model selected in that assistant's home,
and Hermes resolves the account and request format. It never opens an assistant
conversation, loads memory, gives the model tools, or writes a notebook record.
The notebook's separate small-job connection does not replace the assistant's choice.
On an API-only installation without a connected assistant, the command uses that
installation's saved model endpoint instead.

Provider terms still govern the selected connection. Installing an add-on does not
expand a subscription's permissions. Godspeed does not silently switch to another
provider, paid model or subscription when the selected connection fails.

The one exception is a backup AI the user connected themselves (Settings, Your AI,
Backup AI; or `/backupai` in Telegram on the one-line server). Godspeed never adds one.
When the selected connection fails, the command asks the backup once, for that request
only, and the next request tries the selected connection first again. With Hermes the
backup is the first entry of its fallback chain (`fallback_providers` in the assistant's
`config.yaml`); on an API-only installation it is the second saved endpoint
(`.godspeed/provider-backup.json`). A request that ran out of its time is not repeated
with the backup. Without a backup, a failure is a failure, as before.

## Command contract

```
godspeed-model --workspace /path/to/godspeed
```

Send one JSON object on standard input:

```json
{"system":"Return a JSON verdict from the supplied facts.","prompt":"An invented example.","timeout_ms":120000,"max_tokens":2048}
```

The command returns one JSON object on standard output:

```json
{"text":"{\"verdict\":\"like\"}","provider":"the-selected-provider","model":"the-selected-model"}
```

When the backup answered, `provider` and `model` name the backup and the object carries
`"backup": true`. An add-on that keeps its own record of which model answered should
keep that too.

Only the host selects the provider and model. Requests cannot name credentials,
programs, endpoints, tools or a different provider. A nonzero exit means no usable
answer. The add-on must validate the answer and must not turn an AI error into an
external action.

`--check` or `--describe` returns `configured`, `provider` and `model` without
refreshing credentials or sending an AI request, and `backup` with the backup's
`provider` and `model` when one is connected. This proves configuration only, not that
the account can answer now.

The default time budget is 120 seconds; allowed values are 1 to 240 seconds.
The output budget is 128 to 8,192 tokens, default 2,048. System and prompt text are
each limited to 256,000 bytes. Add-on requests share one host execution slot; time
spent waiting counts against the request deadline. Private receipts keep only the
time, outcome, selected route, whether the backup answered, and elapsed time, never the
prompt or answer.

## Installation

Assistant wiring installs the command in the assistant home's `bin` folder and a
stable Node launcher at `<workspace>/.godspeed/model.mjs`. An add-on whose background
service has no assistant PATH can run that launcher with the installation's Node.
Windows wiring also writes a `.cmd` form. Existing installations must update their
Godspeed host helper before an add-on can use this connection; the add-on should
ask for that update rather than ask for another AI account.

`GODSPEED_MODEL_WORKSPACE` can name the workspace when `--workspace` is absent.
The command also accepts the usual `GODSPEED_WORKSPACE`, `GODSPEED_ROOT` and
`GODSPEED_DIR` locations. Credentials stay in the host's existing private files.

On the one-line Docker server, the server installer also creates a host launcher
at `<server installation>/.godspeed/model.mjs`. Its `model-host.json` identifies
that installation. A host add-on uses it to call the fixed `godspeed` Compose
service as its `hermes` account over standard input and output. The helper and selected connection stay
inside the existing container. The launcher opens no network port and forwards no
credential. It refuses another workspace, service or executable. An existing
global `godspeed-model` command belonging to a native installation is preserved.

For a native Hermes installation, Godspeed follows the verified assistant launcher to
its own Python and source folder. When that installation uses Hermes' package manager,
its own bootstrap selects its installed dependencies before the helper reads the current
home's model settings. When that Python cannot load Hermes for the account the command
runs as (its bootstrap stops, or a module Hermes needs is missing), the command tries the
other Pythons of the same installation in turn, the virtual environment of Hermes' own
source folder last. Nothing has been asked of any model at that
point, so no request is sent twice. The one that loaded is remembered in
`.godspeed/assistant-python.json` until the executable changes or that Python stops
loading Hermes. No other installation, account, provider or login is selected.

When no Python of the installation loads Hermes, the command fails with "Godspeed could
not load its AI program (Hermes) on this computer", naming the missing module when one
is missing, and says that this is not a usage limit or a sign-in problem.

The Linux and Mac installer checks the Hermes it finds the same way (`--check`, no model
call) before it writes `.godspeed/assistant.json`. A Hermes that does not load for the
installing account never replaces one that does; the installer keeps the earlier one and
says why. When none loads, the installer says so and the update still completes: the
update did not cause it, and putting the earlier version back would not repair it.

## The local notebook API in Docker

The integrated Docker image sets `GODSPEED_LOCAL_PORT=47832`. This opens a second
notebook API listener on `127.0.0.1` **inside the Godspeed container only**. It shares
the running notebook's store and the native local API contract: notes, collections and
`addon-deadlines` use the same routes and protections. Requests must use a local Host;
cross-origin browser requests are refused.

This port must never be published by Compose or proxied through the public HTTPS server.
A host add-on reaches it through the installation's fixed `godspeed` service with
`docker compose exec -T`, sending the request body over standard input. It does not copy
the owner's session or bearer credentials. The existing network-facing notebook port
47831 still requires owner sign-in, even for a loopback request to that port.

The extra listener is opt-in outside the Docker image: `GODSPEED_LOCAL_PORT` names its
port. Native installations keep their existing local API on 47831 without an extra
listener. This Docker local door is available from Godspeed Mission Control 2.0.0-beta.6;
the beta.5 image does not have it.

## Notes an add-on writes

An add-on writes notes the way the notebook's own screens do, through the door that answers
only on the same machine: `POST http://127.0.0.1:47831/api/query` with
`{"table":"notes","operation":"insert","values":{...}}`, and `"operation":"update"` with
`"filters":[["eq","id","<the note's id>"]]` to change one.

A few minutes after a note is written, the notebook's own processing reads it: it adds a type,
topics, a summary and tags, links the people it names, and proposes facts, timeline entries and
new people for the Review Queue. It reads one note at a time, oldest first, at most 40 a day by
default.

### Searchable, not processed

An add-on that writes many notes and has already put what matters into them, such as one note
per scanned letter with its summary and key facts, marks each note with `"skip_processing": true`:

```json
{"table":"notes","operation":"insert","values":{"title":"Invoice from an invented roofer","content":"...","folder_path":"Documents","source_app":"your-add-on","skip_processing":true}}
```

Such a note stays visible to the assistant and is found by search exactly like any other note.
Processing never queues it, the bulk runs (Classify, Enrich from notes and timeline, Enrich
profiles now) leave it out, and it never counts against the daily limit, so the user's own notes
are not held back behind a pile of letters. The user can still process one such note from its own
menu. Setting the field to `false`, or removing it, makes the note a candidate again; marking a
note that was waiting takes it out of the queue. An add-on that wrote notes before it set the mark
can add it to them with an update.

`"ai_visibility": "hidden"` is something else: it hides a note from the assistant and from
search.

### When a note goes, its suggestions go

What processing proposed from a note waits in the Review Queue only while the note still holds
it. When a note goes to the trash or is deleted, every suggestion from it that is still waiting is
withdrawn. When an edit takes out of the note's title and text the sentence a suggestion quotes,
that suggestion is withdrawn. It happens in the same write as the change to the note, whichever
way the note was saved. A suggestion the user already kept stays; one they removed or blocked is
not touched.

A withdrawn suggestion has `"status": "withdrawn"` and a `withdrawn_reason` of `source_trashed`,
`source_removed` or `source_text_gone`. It is not shown or counted in the Review Queue and cannot
be kept. When the note comes back from the trash, or the sentence comes back, it waits again,
unless processing has meanwhile proposed the same thing from the note's new words.

So an add-on that takes its note back out of the notebook, for example by emptying the note and
moving it to the trash in one update, also takes back what processing proposed from it.

## Deadlines an add-on keeps

An add-on that finds a date the user must keep, such as a documents add-on reading "pay by
20 November" in a letter, makes it a Godspeed deadline. It is an ordinary deadline: a file in the
mission control's `due/` folder, shown in the deadline list, said by the deadline reminders and
the morning brief as its day comes, and closed or moved by the user the usual way. The add-on
sends no reminders of its own, so nothing is reminded twice.

The add-on reaches its deadlines on the same door as its notes, the one that answers only on the
same machine: `POST http://127.0.0.1:47831/api/functions/addon-deadlines`. Every request names
the add-on (`addon`: small letters, digits and dashes) and an action. The answer is
`{"data": ...}`; a request that cannot be done is HTTP 400 with `{"error": "<a plain sentence>"}`.

Each deadline has the add-on's own `key`: letters, digits and `. _ : # / -`, at most 120, for
example the letter's mark and which request in it this is (`5d41402abc4b2a76#2`). One add-on makes
one deadline per key, however often it asks, also after it lost its own records or stopped half
way, so it should ask again rather than remember.

Make one:

```json
{"addon":"your-add-on","action":"create","key":"5d41402abc4b2a76#1","title":"Pay the invented water bill of 212.40 EUR","due":"2026-11-20","done_when":"The bill is paid.","cost":"A reminder fee and interest.","link":"https://paperless.example/documents/7/details"}
```

`due` is the last day, `YYYY-MM-DD`; `start` (optional) the first day it can be done, otherwise
today. `title`, `done_when` (what is true when it is done) and `cost` (what passing the day costs)
are one line each, in the user's language, because the reminders say them. `link` is an http or
https address. The answer is `{"created": true, "deadline": {...}}`, or `{"created": false,
"deadline": {...}}` when that key already has one, which is then left as it is.

Look up its deadlines: `{"addon":"your-add-on","action":"list"}` answers `{"deadlines":[...]}`,
each `{key, slug, title, due, start, state, touched, closed_on, link}`. `state` is `open`,
`unopened` (it starts later), `closed`, `dropped` or `needs-a-look` (someone broke its file by
hand).

Change one: `{"addon":"your-add-on","action":"update","key":"5d41402abc4b2a76#1","due":"2026-11-27"}`,
with `due`, `title` or both, for example when the letter's date was corrected. **A deadline the
user touched is the user's.** Once they changed its title or a date (also a day to aim for), or
closed or dropped it, `touched` is `true` and an update answers `{"updated": false, "touched":
true}` and changes nothing, for good. Otherwise `{"updated": true}`.

Close one: `{"addon":"your-add-on","action":"close","key":"5d41402abc4b2a76#1"}`, for example
when the add-on is uninstalled and its reminder should not outlive it. It calls the deadline off
(dropped, as if the user had dropped it): the page stays as history and nothing mentions it again.
The answer is `{"closed": true}`. Only a deadline this add-on made can be closed: another add-on's
key or one the user made answers HTTP 400, "No deadline of this add-on has that key.", and
changes nothing. A deadline the user touched, or one already closed or dropped (so also a second
close), answers `{"closed": false, "touched": true}` and changes nothing; that is nothing left to
do, so an uninstall can repeat the call safely.

A Godspeed from before this answers HTTP 400, "Processing function has not been ported:
addon-deadlines". The add-on then makes no deadline and should tell the user once that updating
Godspeed lets it keep their deadlines.

In the file, three lines say whose a deadline is: `ADDON`, `ADDON-KEY` and `ADDON-STATE`, a
fingerprint of its title and dates as the add-on last wrote them. `mc-due add --addon <name>
--addon-key <key>`, `mc-due addon-update` and `mc-due addon-close` are the commands behind the door; an add-on uses the
door, which runs them under the notebook's lock in the right mission control.

## Space an add-on can give back

Every night, and at once when a server's disk is 80% full, Godspeed frees disk space itself from
what can always be made again (`notebook/core/disk-keeper.mjs`): old temporary files, its own
leftovers, and what installed add-ons declared. An add-on whose data can grow, such as work copies
of repositories, build outputs or renders, declares the folders that hold only such data, and
Godspeed removes their old entries. Nothing else of the add-on is ever touched.

The declaration is a file named `disk-keeper.json`. Godspeed reads it from the add-on's own folder:

- `.godspeed/addons/<id>/disk-keeper.json` in the mission control, when Godspeed fetched the add-on;
- `~/.godspeed/addons/<id>/disk-keeper.json` in the home of the account Godspeed runs as;
- `/usr/local/lib/<id>/disk-keeper.json` on Linux, for an add-on installed for the whole server;
- or `.godspeed/rebuildable/<id>.json` in the mission control, when an installer writes it there.

`<id>` is the add-on's name in small letters, digits and dashes, and the file's `addon` must be the
same. This is the Forge's file:

```json
{ "format": 1, "addon": "godspeed-forge",
  "about": "The folders the Forge can make again.",
  "account": { "settings": "/etc/godspeed-forge/driver.json", "key": "server.factory_user" },
  "rebuildable": [
    { "path": "~/.archon/workspaces/*/*/worktrees/*", "older_than_days": 3,
      "what": "factory work copies: one folder per lap of the factory",
      "never_while": "a process has it as its working folder or has a file open in it" },
    { "path": "~/.archon/temp/*", "older_than_days": 3, "what": "scratch folders the factory's tools make while they work" }
  ] }
```

- `rebuildable`: at most 20 entries. Each `path` is a full path, a path starting with `~/`, or, in
  a file in the add-on's own folder, a path read from that folder. It names at least one fixed folder
  and then the entries that may go: each `*` stands for one name or part of one, never for more
  than one folder level, and at most four parts follow the fixed folder. What the last part matches
  is removed whole. `.` and `..` are refused.
- `~/` is the home of the add-on's `account`. `account` is an account name, or a settings file of
  the add-on (a full path) and the dotted key in it that names the account, read each time. Without
  `account`, or when that settings file or key is not there, `~/` is the home of the account
  Godspeed runs as. Another account is looked up in `/etc/passwd`, on Linux only, and in its home
  only that account's own entries are removed, only when Godspeed runs as root, and by `rm -rf`
  run as that account, so a folder swapped for a link mid-way can never make root remove anything
  else. Root removes a tree in place only when it and every folder above it are root's own and
  closed to others (a sticky folder such as /tmp counts as closed).
- `older_than_days`: an entry goes only when nothing in it was written for this many days (1 to 3650).
- `what`: plain words for what the entries are. The words before the first `:` or `;` name them
  in the one notice the owner gets when the disk is still full after everything that can go went;
  all of it goes in Godspeed's log.
- `about` and `never_while` are words for people. Godspeed always applies its own checks below,
  whatever they say.

An entry stays when anything in it is newer than the rule, when a running program has anything in
it open or works in it (Linux reads `/proc`; on Windows a folder in use cannot be claimed), when it
holds a socket, a pipe, a device or another file system, when it is a link, or when it belongs to
another account than the one allowed. Links are never followed and other file systems are never
entered. A fixed folder that holds the mission control, the assistant's home, Godspeed itself, the
person's home or the account's whole home, or that lies inside the mission control (other than
inside the add-on's own fetched folder), is refused, and the log says why. Godspeed cannot see a run
the add-on has paused: the age rule is what keeps it, so pick one longer than a pause lasts.

A file Godspeed cannot read, a file others may change (on Linux and macOS it must belong to root or
to Godspeed's account and not be writable by everyone) and an entry it cannot use are left out and
named in the log; they never stop the other steps. Declare only data the add-on makes again by
itself when it is missing. An uninstall removes the file with the add-on's folder, and the one in
`.godspeed/rebuildable/` if its installer wrote one there.

## A web address for an add-on

On a Linux server installed with Godspeed's Mac and Linux installer, the notebook's web address
comes from Caddy: Godspeed's own (the `godspeed-https` service, whose configuration the installer
writes whole on every update) or the server's own (`caddy.service`, to which the installer adds the
notebook's site, `/etc/caddy/godspeed-notebook.caddy`). Both read the folder
`/etc/caddy/godspeed-addons/`. An add-on that needs a web address writes a file of its own there and
never edits a Caddy file that Godspeed or the server's owner writes. Godspeed never writes in the
folder, and an update never takes a file out of it.

There are two kinds of file. Name each after the add-on and end it in `.caddy`.

**A site of its own**, in `/etc/caddy/godspeed-addons/<add-on>.caddy`: the server's name with a port
of its own, or a name of its own, never the notebook's own address (Caddy refuses two sites for one
address).

```caddy
# The invented archive's web address. your-add-on writes this file.
srv1.example.com:48444 {
	reverse_proxy 127.0.0.1:8000
}
```

**Paths on the notebook's own address**, in `/etc/caddy/godspeed-addons/paths/<add-on>.caddy`, such
as `https://srv1.example.com/your-add-on/` (with the notebook's port, `:48443`, where the server's
Caddy already served that name). Caddy handles them before the notebook's own pages, so
put everything in a `handle_path` or `handle` block under a path with the add-on's name, and never
take a path the notebook uses.

Such a path is open to anyone who has the address. To show it only to whoever is signed in to the
notebook, ask the notebook's web door first: its `/api/session` answers 200 for a visit that is
signed in and 401 otherwise. The web door is `127.0.0.1:47833` unless the installation chose another
port; the `reverse_proxy` line in the notebook's site names it. A visit that is not signed in is sent
to the notebook's address, which asks for the sign-in:

```caddy
# your-add-on's pictures, for whoever is signed in to the notebook. your-add-on writes this file.
redir /your-add-on /your-add-on/ 308
handle_path /your-add-on/* {
	forward_auth 127.0.0.1:47833 {
		uri /api/session
		@signin status 401
		handle_response @signin {
			redir * / 302
		}
	}
	root * /var/lib/your-add-on/pictures
	file_server
}
```

Write `redir * / 302`, with the star: in `redir / 302` Caddy takes the `/` for a path to match, and a
visit that is not signed in is let through.

### Caddy takes the file

Caddy reads the folder when it reads its configuration again:

- When `/etc/systemd/system/godspeed-https.service` exists, Godspeed brings its own Caddy. It has no
  admin endpoint, so a change is a restart: `systemctl restart godspeed-https.service`. A file it
  cannot read stops it, and the notebook's address with it.
- Otherwise it is the server's Caddy: `systemctl reload caddy`. A reload it refuses leaves it
  serving what it served before.

So check the file before Caddy takes it, with the program and the configuration the service runs:
`caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` for the server's Caddy, and for
Godspeed's own the program and the `--config` file named in the `ExecStart=` line of
`godspeed-https.service`. When the check, the reload or the restart fails, take the file out again
and reload or restart once more. A file Caddy cannot read would also stop Godspeed's next update from
setting the notebook's address.

The installer makes the folder once Caddy reads it. A Godspeed from before this has none: the add-on
should not make the folder itself, since nothing would read it, and should tell the user once that
updating Godspeed gives it its address. The one-line Docker server's Caddy runs in a container of its
own and reads no such folder, and a computer has none. When Godspeed is uninstalled its Caddy stops
reading the folder; the folder and the add-ons' files stay.

## A file for somebody outside, under a link that ends

An add-on can offer one file to a person who has no sign-in (a tax adviser, for the monthly
package) under an address like `https://srv1.example.com/shared-file/<token>`. It works on both of
the notebook's doors, answers `GET` and `HEAD`, and gives the file as a download with its own name.
The add-on offers it by writing `.godspeed/addons/<add-on>/shares.json`:

```json
{"shares": [{"token_sha256": "<64 hex characters>", "path": "/absolute/path/to/package.zip",
  "name": "package.zip", "sha256": "<64 hex characters, the fingerprint of the file>",
  "expires_at": "2027-01-31T23:59:00Z"}]}
```

- **The token** is 32 random bytes from a secure source, written as base64url without padding (43
  characters). Only its SHA-256 (`token_sha256`, lower-case hex) is written down; the token itself
  goes into the link and nowhere else. A token that is not exactly 43 letters, digits, `-` and `_`
  is refused.
- **The link is the only key.** Whoever has it can download the file until it ends, so a file with
  private content should have a password of its own (an encrypted zip).
- **`expires_at`** is an ISO time with a zone (`Z` or `+01:00`), at most 90 days ahead. An entry
  that is later, has no valid time or is already past is not served.
- **`path`** is absolute, a regular file of at most 100 MB, with no link to it and no link or
  junction in the folders on the way. **`sha256`** must be the fingerprint of the file as it is: a
  file that changed after the entry was written is not served, so write the entry when the file is
  final. `name` is what the downloader sees (slashes and other odd characters become `_`).
- **Ending a link early** is taking its entry out of the list. The server reads the list on every
  visit, so it ends at once. A list that is broken, over 1 MB or has a link in place of the file
  silences that add-on's links only, and at most 1000 entries per add-on are read.
- **Write the list safely** while the server reads: write the new list to a file next to it in the
  same folder (`shares.json.tmp`), then rename it over `shares.json`. A rename is whole or not at
  all, so the server never sees half a list. Write the file first, the entry after.

Every refusal (never offered, ended, malformed, file missing or changed) is the same plain 404
page, in about the same time. More than 30 wrong tokens in 10 minutes from one address (an IPv6
address counts by its /64 block; behind Caddy the address Caddy reports) get a 429 for that address;
nobody else is slowed, and a right token always works, whatever else came from its address. The answer is `Content-Disposition:
attachment`, `application/zip` or `application/pdf` for those two endings and
`application/octet-stream` otherwise, with `no-store`, `nosniff`, `noindex` and `Referrer-Policy:
no-referrer`. A byte range works, and the answer carries `ETag: "<sha256 of the file>"`, so a broken
download goes on (a `Range` with a different `If-Range` gets the whole file). A download is cut
at once when the file changes while it is sent, when its entry is taken out or its day passes, and
after a minute without progress.

**Caddy's own log.** The link carries its key in the address, and Caddy's log writes the address
of a download that breaks off. Godspeed's own Caddy (`godspeed-https`, and the Docker servers) is
configured to write `/shared-file/-` instead; an update writes that configuration again, so an
existing installation gets it with the next update (a Docker server when its start file is
written again). The server's own Caddy (`caddy.service`) is not Godspeed's to change: its owner
who wants the same adds to the global options of the Caddyfile
`log { format filter { request>uri regexp "/shared-file/.*" "/shared-file/-" } }`. Until then that
log may hold working links. Neither the token nor the path is
written to a log or an answer.

**The web address to build the link from** is the environment variable `GODSPEED_WEB_ADDRESS` (the
whole `https://host[:port]`, set by the Linux installer and the Docker server; an add-on's page process inherits it, while a
program started another way, such as cron, may not have it). When it is empty the notebook has no public address (a computer), so
make no link and say so.

## A page through the notebook

An add-on's page needs no administrator step and works the same on a Linux server, Windows, a Mac and Docker: the notebook runs it and opens it for you. The add-on writes `.godspeed/addons/<id>/page.json`:

```json
{"command": ["node", "bin/your-add-on-page.mjs", "8431"], "port": 8431, "title": "Your add-on"}
```

- `command` is a list: the program, then its arguments (no shell). The notebook starts it under its own account with the mission control folder as the working directory, so every file the page writes belongs to the same account as the rest of the mission control.
- `port` is the one the page listens on, on `127.0.0.1`, from 1024 to 65535. `title` is optional and is what Settings > Add-ons shows as the link.
- The notebook reads the files within a minute (every 15 seconds): a new file starts the command, a changed file restarts it, a removed file stops it. A command that stops is started again, no more than once a minute. A command that cannot start is logged and tried again; the notebook keeps serving.
- A visit to `https://<notebook address>/addons/<id>/` and below is passed to the page only when it is signed in to the notebook (on this computer's own door, which has no sign-in, it always is). A visit that is not signed in is sent to the sign-in page, and a page that is not running answers "not running right now".
- The page sees the path with `/addons/<id>` taken off, and the header `X-Forwarded-Prefix: /addons/<id>`, so it builds its links with that prefix. It never receives the notebook's session cookie.
- An `id` outside `a-z`, `0-9` and `-`, or a port the notebook itself uses (or another add-on's page names), is refused with one line in the notebook's log; nothing else changes.

This does not replace the Caddy file in "A web address for an add-on", which stays as it is. Limits: a notebook that is killed without stopping leaves the page's process running, and a restarted notebook's command then finds its port taken and tries again each minute until that process is gone; on a Mac only the command itself is stopped, not what it started.

## An add-on's pages in the notebook

An installed add-on can have its own entry in the notebook's menu, with pages drawn from the notebook's own components (so they look like the rest of the notebook, light and dark, on a phone and on a desktop). The door above, `/addons/<id>/`, is unchanged and stays the way to show an add-on's own web app.

The add-on's catalog entry (`third-party/addons/catalog.json`) names two optional commands, run like `setup` and `check` (from the add-on's own folder, from the mission control folder, one program, no shell):

- `pages`: prints JSON on stdout and exits 0. `changed`: the notebook runs it with `--field <part id>` after it wrote a bound field. If the command fails, the page shows a warning and the saved value stays in the note.
- `action <id>` and `job <id>` are run through the same program as `pages` (`<program> action <id>`, `<program> job <id>`).

```json
{"format": 1, "menu": {"title": "Dating", "icon": "heart"},
 "pages": [{"id": "profile", "title": "Profile", "parts": [
   {"kind": "text", "id": "about", "title": "About", "bind": {"note": "Dating/Profile.md", "section": "About"}},
   {"kind": "list", "id": "likes", "title": "Likes", "bind": {"note": "Dating/Profile.md", "section": "Likes"}},
   {"kind": "action", "id": "scan", "title": "Scan", "action": "scan", "label": "Scan now", "inputs": [{"id": "name", "label": "Name"}]}]}]}
```

- Page and part ids use `a-z`, `0-9` and `-`. The page shows its optional `intro` above the parts. The page opens at `/dashboard/addons/<id>/<page>`. The menu entry shows `menu.title` and an icon from a short list (`book-heart`, `briefcase`, `camera`, `heart`, `sparkles`, `star`, `video`; any other name is a puzzle piece). It exists only while the add-on is added and its `pages` answers; an open notebook refreshes the menu on focus and every 15 seconds. When it detects removal, the open add-on page offers a link back to the notebook.
- Set optional page-level `walk: false` to hide Lead me through, ignore incoming `?guide=1`, and leave the page out of walkthrough links from chat. `walk: true` or omitting the setting keeps guided help available on eligible pages. The page detail response includes the setting when it is a boolean. Field discussion and page chat remain available.
- A page can declare `chat: {label, prompt}`. Its button, showing `label` (up to 120 characters), opens the page's docked chat. The optional `prompt` (up to 500 characters) then waits in the message box as a proposed question; nothing is sent until the person sends it, as it is or changed. Without a prompt the box is empty.
- Part kinds: `steps` (`steps: [{title, state: done|current|todo}]`), `text` and `list` (`label`, `hint`, `guide`, `bind`; `guide` is up to 4000 characters of plain text telling Godspeed what the field is for and how to help with it, and longer text is cut), `choice` (`text`, `choices: [{id, title}]`, `value` for the selected id, `action`), `note` (`note`: a path under `notebook/`), `people` (`filter: {property, value}`: the people whose property has that value), `action` (`action`, `label`, `inputs`), and `files` and `app-board` (each in its own section below). A kind the notebook does not know shows as one plain line. Everything is shown as text; HTML or script from an add-on is never drawn or run.
- A step in a `steps` part may carry `"action"` (an action id, same pattern as an action part's `action`; dropped if invalid) and `"sub"` (one short line, up to 120 characters, shown under the title). When at least one step has an `action`, the notebook draws the part as a rail of equal buttons: a number (or a check when `state` is `done`), the title and the `sub`. A step with an `action` is a button that runs that action with no inputs through the same action protocol as an action part (`refresh`, `failed`, `working` and `ask` replies behave the same); the notebook posts `{page,part,action}` with the steps part's id, so a job listing for it uses `{"part": "<steps part id>"}`. The `current` step is highlighted and not clickable, and a step without an `action` is a disabled button whose `sub` can say why. Without any `action` the part stays a plain list. Older notebooks ignore both fields.
- A `people` part can associate display details and discussions with existing contacts, for example
  `"people": [{"id":"<contact id>","discussions":[{"id":"prepare","title":"Prepare for the date","prompt":"Help reflect on this person's interests."}]}]`.
  The filter still selects the contacts, and the notebook supplies their names and person links.
  Each association row requires a nonblank record `id`, which may appear only once per `people` part.
  Optional fields are `note`, `open_tab`, `app`, `discussions`, `name`, `person`, and `stage`.
  Any other key in an association row causes the notebook to reject the entire page declaration.
  The notebook uses the record's name and does not display `person` or `stage` separately.
  The notebook collapses whitespace in a `note` to single spaces, trims it, and keeps the first
  300 UTF-16 code units. A nonblank result appears as one line beneath the name. An `app` slug with
  lowercase letters and digits in hyphen-separated segments appears as a pill, except for `other`.
  Use `open_tab: "profile"` or `open_tab: "conversation"` to open a specific tab. Other values are ignored.
  The page response includes the usable `note`, `open_tab`, and `app` values on matching rows.
  A contact hidden from Godspeed keeps its person link and display details and loses its discussion buttons.
  Put all of a contact's topics in that row's optional `discussions` list. Each list
  has up to five discussions. Each inner discussion object has exactly `id`, `title` and `prompt`:
  a discussion ID, a nonblank title of at most 120 characters and a nonblank prompt of at most 500
  characters. Discussion IDs are unique within a list. A page can repeat a person and discussion
  pair only with the same title and prompt.
  Discussion buttons open a conversation for that person and topic. Until it has begun, the message box
  proposes "Help me think through this discussion." and nothing is sent until the person sends it. The local conversation identity
  includes the signed-in account, add-on, real page ID, current visibility scope, contact ID and
  discussion ID, so two topics for one person never share a transcript. Godspeed receives the
  server-resolved declaration as plain context, and the conversation has its own history.
  Starting a discussion grants no permission to save or send anything.
- `text` and `list` are bound with `bind: {note, section}`: `note` is the path of a note under `notebook/` (no `..`, no link, not outside), `section` the heading whose lines are the field (including nested headings, up to the next heading at the same or a higher level; a missing heading is added at the end). A list edits the bullets before the next heading and leaves nested sections in place. The note must already exist. A section binding uses the first exact-case heading, or the first heading that matches without regard to capitalization. A text save is refused if its headings would redirect the binding or introduce another matching heading. The page endpoint returns a `binding` token with the field value. A field save sends that token with its base text. If the declared note or section has changed, the notebook leaves both notes alone, keeps the draft visible, and skips `changed`.
- A manual edit is saved after a pause in typing, through the same records path as the note editor (history, changes log, sync). Only that section changes; edits elsewhere in the note are kept. If the section changed since the page loaded it, nothing is written: the page shows the newer text beside what the person typed and they choose, and what they typed is also kept under Settings > Review conflicting edits. After a write the notebook runs `changed --field <part id>`; if that fails the text stays saved and the page says so.
- Visible text and list fields offer Discuss with Godspeed below the editor. It opens a focused conversation in the page’s docked chat with a proposed question in the message box, "Can you help me with <label>?", and sends nothing until the person sends it, as it is or changed. A proposed question replaces an empty box or an earlier untouched proposal, never words the person typed. The conversation is about that field only: Godspeed is told to stay on it and follow its `guide`, and can use other visible values on the page as background. The page chat is not held to one field, even when it remembers the field last edited. When Godspeed's answer would also change the field although the person only asked about it, the change is not offered and the answer is shown on its own. An answer that fails Godspeed's own check before it is shown is replaced by a sentence saying so and asking the person to ask again or say more. Fields backed by notes hidden from Godspeed are edited by hand. A suggestion appears beside its editor for review and can be edited in place. Choose Use this text or Use this list to save it, or Keep what I have to discard it. The review lists any linked fields that will also change. A suggestion for several distinct fields has one group review and one Use these changes action. If an affected field changes in the meantime, the group stays unsaved and the editor keeps its draft. The notebook tries to keep each affected version for conflict review and reports if any copy could not be saved. If a source becomes private, the notebook refuses the proposal before making review copies. If suggestion text also appears in a private field, Godspeed cannot use that suggestion in chat. A chat revision replaces the current suggestion when it covers the same requested fields and the person has made no intervening edits. A checked suggestion can be used as written or edited on the page first. Choose Prepare again if the page asks to rerun the check. Separate proposals wait for review. During a guided walk, use the buttons or type Next, Back, Skip or Stop in the dock. The current step offers a separate Use and next action for its checked suggestion. Next, Skip and Back discard untouched previews from the departing step and keep edited suggestions for later review. Stop leaves the current suggestion ready to review or use.
- A bound `text` or `list` part can declare optional `brief` and `check` action IDs. Each ID is a string of 1 to 60 lowercase letters, digits or hyphens. An invalid ID makes Godspeed’s draft unavailable for that field and leaves its manual editor working. Before Godspeed drafts, `brief` receives `{page, field}` on stdin. A `done` reply can provide guidance in its message, and an empty message is valid. A failed brief or invalid hook on an affected linked field also prevents a saveable proposal.
- Before offering a draft for approval, the notebook runs `check` with `{page, field, value}` for each affected field that declares it. The value is text for a text field and an array of strings for a list. A `done` response approves it. Any other response refuses it. Godspeed can try drafting once more with the reason. The notebook checks typed revisions before approval. Each hook is a bounded command with a single reply.
- AI hooks run as installed add-on code with workspace access. A brief message or check refusal may be sent to Godspeed. Add-on authors must keep private workspace data out of these messages.
- Hidden fields stay out of Godspeed's help. The notebook never puts a hidden field's value into a hook's input. Before a brief's message or a check's refusal reason reaches the model, the notebook replaces every occurrence of each hidden field's current value, as exact text and as the same text with its whitespace collapsed (a list as each item and as the whole list), with `[hidden field]`. This covers the first draft, the redraft after a refusal and the final reply. It cannot catch a paraphrase, so add-on authors must still keep private data out of these messages.
- For page actions using the older unscoped protocol, `action <id>` gets the inputs as JSON on stdin and prints `{"state": "done|ask|failed|working", "message": "...", "refresh": false, "job": "<id>"}`. For `ask`, the notebook shows the message as a question and sends the reply to the same action as the `answer` input alongside the values currently shown in the action form or the original choice. When you return, the action form shows its last submitted form values. The current page declaration controls the selected radio option, and Answer uses the original choice. In follow-up input, the answer to the question takes precedence over any form input with the ID `answer`. If the command changes, start the new action to get a new question. For `working` with a job ID, the notebook asks `job <id>` every two seconds during the current visit. Leaving the page stops that polling. On return, the last received progress is visible. If the first working reply arrives after you return, that visit can start polling the job. The notebook shows long messages in full under More.
- An action reply in state `ask` can supply up to five answer buttons, for example
  `{"state":"ask","message":"What next?","choices":[{"id":"keep","title":"Keep this result"}]}`.
  Each row has exactly an add-on ID and a nonblank title of at most 120 characters. IDs must be
  unique within the reply. The notebook displays titles as text and sends the selected ID as
  `answer` with the original submitted inputs. Omit `choices` or pass an empty list for a text answer.
- Every page load calls `pages` again, including the reload after a field save, action or finished job. The menu can reuse its summary for one minute and refreshes it after those operations. The add-on has 20 seconds to answer `pages` and 120 seconds for an action. When a successful declaration lists other pages and omits the open page, the notebook closes that page editor. When `pages` fails, the add-on has no menu entry and Settings > Add-ons says so in one line. An already open page retains its drafts while it waits for a successful reload.

### Pictures and downloads

A `files` part lists pictures and the actions available for each one.

```json
{"kind": "files", "id": "photos", "title": "Pictures",
 "files": [{"id": "beach", "title": "Beach", "state": "Kept",
            "path": "/absolute/add-on-data/beach.png", "mediaType": "image/png",
            "actions": [{"id": "keep", "title": "Keep", "action": "keep"},
                        {"id": "drop", "title": "Drop", "action": "drop", "confirm": true}]}],
 "uploads": [{"kind": "portrait", "title": "Add a portrait", "action": "upload-photo"}],
 "downloadAll": {"title": "photos.zip", "path": "/absolute/add-on-data/photos.zip"}}
```

- File IDs, per-file action IDs, and upload kinds must be unique within their respective lists. They and the command IDs use the same grammar as part IDs. Keep a file's ID stable. Each path must name a canonical, absolute, regular local file. The browser receives only the notebook URLs, labels and selectors.
- Previews and downloads use the notebook's usual sign-in rules. The loopback notebook recognizes the local owner automatically. The web listener requires a valid session. Every file response checks the latest accepted listing before it starts. Set `mediaType` to exactly `image/jpeg`, `image/png`, `image/webp`, `image/gif` or `image/avif` to show a preview. Missing, differently capitalized or other values offer a download. The optional archive is a finished file supplied by the add-on. Its title is the suggested filename.
- A file action may carry `"icon": "remove"`: the notebook draws it as a bin icon button (with the action title as its tooltip and `<action title> <file title>` as its accessible name) instead of a text button. It still asks for confirmation when `confirm` is true. Any other `icon` value is dropped and the action is drawn as a text button. Every file's download is an icon button, and `downloadAll` shows its declared `title` next to the download icon.
- Per-file buttons use the existing action endpoint with `{page,part,file,fileAction}`. An action with `confirm: true` or a `drop` ID or command requires the person's confirmation and `confirmed: true`. The notebook calls the selected command with `{file}` and the job context below on stdin. A reply of `ask` shows answer controls on that card and sends `answer` back to the same listed file and action. Mark any action that erases the person's data with `confirm: true`.
- Uploads go to `POST /api/addons/<addon>/pages/<page>/files/<part>/upload/<kind>` as multipart form data with one `file` field. The notebook applies the same file limit as note attachments and hands the declared action `{kind,path,name,mediaType}`. The original name is metadata. The path is a private temporary file. Durably adopt the file into add-on storage before replying `done`. Reply `failed` with a short reason if you cannot keep it. Upload handoff is synchronous. The notebook cleans up staging after the command and does not copy the file into notes or Git.

### Apps on a board

An `app-board` part lists apps in sections, as the Wingman's My apps page does. The person moves an app by its handle (with a mouse, a finger or the keyboard), adds one by name and website, reads the add-on's assessment of it, and opens a side sheet to edit it: its name and website, its profile texts (each with its own conversation with the add-on) and its photos in order.

```json
{"kind": "app-board", "id": "apps", "title": "My apps", "assistantName": "Wingman",
 "sections": [{"id": "in-use", "title": "In use", "empty": "No apps here yet.",
   "apps": [{"id": "feeld", "name": "Feeld", "url": "https://feeld.co", "source": "Suggested by Wingman",
             "assessment": {"why": "It fits the people you want to meet.", "watch": "The local pool may be small.",
                            "checked": true, "source": "feeld.co"},
             "fields": [{"id": "about", "label": "About", "input": "textarea", "value": "Hello there.",
                         "hint": "", "language": "English", "proposal": "",
                         "conversation": [{"role": "assistant", "text": "Want it shorter?"}]}],
             "photoIds": ["beach"], "formatAdvice": "This app may need a 4:5 crop."}]}],
 "files": [{"id": "beach", "title": "Beach", "path": "/absolute/add-on-data/beach.png", "mediaType": "image/png"}],
 "uploads": [{"kind": "app-photo", "title": "Upload another photo", "action": "apps-upload"}],
 "actions": {"add": "apps-add", "move": "apps-move", "savePatch": "apps-save-patch", "remove": "apps-remove",
             "restore": "apps-restore", "talk": "apps-talk", "useText": "apps-use-text"}}
```

- What the notebook keeps: up to 8 sections; up to 100 apps per section, each app ID once on the whole board; up to 20 fields per app with unique IDs. IDs use the part ID grammar. `name` is collapsed to one line and cut at 120 characters, `url` is kept only when it is an http or https address, `source` is cut at 120, the assessment's `why` and `watch` at 1,200 and its `source` at 300. A field's `label` is cut at 120, `hint` at 300 and `language` at 80; its `value` and `proposal` are cut at 8,000 characters, and only the last 20 `conversation` turns are kept, each up to 2,000 characters. `formatAdvice` is cut at 1,200, an optional `instruction` at 1,000 and `assistantName` at 80. `input: "text"` or `"textarea"` chooses a one-line or a multi-line control; without it, a field named like a name, username or handle gets one line.
- `files` and `uploads` work as in a `files` part: the same signed-in file routes, and the browser never sees a path. `photoIds` are the app's selected photos in order. IDs not in `files` are dropped, and without `photoIds` every listed photo starts selected.
- `actions` names the add-on action for each board command. The notebook calls them through the action endpoint with `{page,part,action,input}`, and only actions the board declares can run. The inputs, all text: `add` gets `{name,url}`; `move` gets `{app,section,index}`, with `index` counting from 0 in the target section; `remove` and `restore` (the Undo after a removal) get `{app}`; `talk` gets `{app,field,message}`; `useText` gets `{app,field}`. `talk` may reply `working` with a job: the notebook asks `job <id>` every two seconds for up to ten minutes, shows the final message and, when that reply carries `refresh: true`, reads the page again for the new proposal. An upload from the board hands the upload action `{app}` along with `{kind,path,name,mediaType}`. An app board upload carries at most eight such text details of up to 1,000 characters each; a `files` part's upload carries none. Any other key in `actions` is dropped.
- Saving goes to `savePatch` and sends only what the person changed: `app` always; `name` and `url` only when edited; `fields` only when a profile text changed, as a JSON object of the changed field IDs and their new texts; `photos` only when the selection changed, as a JSON array of photo IDs in order; and always `base`, a JSON object holding, for each changed value, the SHA-256 hex hash (of its UTF-8 bytes) of the value the page showed when editing began, keyed `name`, `url`, `photos` and `field:<id>`. Shown values are the notebook's projections above: the one-line name, the http or https `url` (or empty), each field's `value` cut at 8,000 characters, and for `photos` the JSON text of the shown selection. A rename sends `{app, name, base}` and nothing else.
- The add-on compares each hash in `base` with the current shown value, under its own lock. When one differs, reply `failed` with `refresh: true` and a short reason. Otherwise apply only the values sent and keep everything else as it is, including texts longer than 8,000 characters, then reply `done` with `refresh: true`. Refuse an edit to a field whose stored text is longer than 8,000 characters, because the person only saw part of it. While the editor is open, the page reloads after every action; when a value being edited changed in the meantime, the notebook pauses Save, shows the current value beside the draft and lets the person keep either.
- A full-profile `save` command is not used. Earlier versions of the board called one, rebuilt from the shown values; since the notebook only holds each text cut at 8,000 characters, that could cut off a longer text the person never touched. A `save` key in `actions` is dropped. A board without `savePatch` shows its values read-only, with one line saying the add-on cannot save app changes from the notebook yet; moving, adding, removing, uploading and the conversations still work, and Use this text is off.
- A notebook from before the board shows the part as one plain line.

### Actions that run as jobs

Ordinary, choice and per-file actions can recover jobs after reload or on another device connected to the same notebook. An ordinary action lists its latest attempt as `"jobs": [{"part": "scan", "job": "scan-1"}]`. A per-file entry also includes `file` and `fileAction`, for example `{"part":"photos","file":"beach","fileAction":"scan","job":"beach-1"}`. List at most one attempt per button, and keep its selectors available while it can be recovered. No `jobBacked` flag is needed. IDs use letters, digits, periods, underscores and hyphens, up to 80 characters, and cannot be `.` or `..`. Keep the attempt listed through completion, failure or stop until a new attempt replaces it.

- The browser sends the previous job ID, or `null` if none was listed, as `previous` on the action request. The notebook adds its own `notebookJob: {page,part,previous}` to command stdin, with `file` and `fileAction` included in that object for per-file actions. Under one atomic claim, compare that predecessor to the current slot before starting work. Return the existing job for a working slot or a stale request, including when the current job already finished. Only a matching terminal predecessor or an empty slot with a null predecessor can start a new attempt. Persist the claim before starting work or acknowledging it. Use a new ID for each new attempt.
- A job start can reply with `{"job":"scan-1"}` or an ordinary working reply with the job ID. Quick and question replies still work. The answer to a question keeps the original inputs and predecessor.
- The notebook polls `GET /api/addons/<addon>/job/<job>?page=<page>&part=<part>` immediately and two seconds after each reply while working. Per-file observations also send `file` and `fileAction` as query parameters. The underlying `job <id>` command reports `working`, `done` or `failed`, with a plain message and optional progress from 0 to 1. Give a failed job a single sentence explaining why. Keep the state and result readable across notebook restarts. The notebook retries temporary status failures and reads the page again when the listed attempt changes.
- The Stop button posts `{page,part}` (also `file` and `fileAction` for a per-file button) to `/api/addons/<addon>/job/<job>/stop`. The notebook checks that the attempt is still listed and calls `job <id> --stop`. Stop the named attempt durably, accept repeated stops, and return the actual state. Use `failed` with a short stopped reason if cancellation won. If completion won, return that result. Keep reporting `working` until cancellation settles.

#### Jobs that wait for an answer

Set `"continuable": true` on an action part, choice part or individual file action to use
this protocol. A running legacy job already listed for the same action can still be
observed or stopped using the legacy protocol. The notebook reserves attempt IDs of the
form `notebook-<UUID v4>` for the new protocol. Continue to list the current attempt,
including while it waits for an answer.
Each attempt can accept one answer. A reply with `choices` offers buttons, and an empty or
absent list offers a text field. Keep a waiting question and its choices stable until the
attempt leaves `ask`.

- The notebook reserves the attempt ID and saves the original inputs and verified
  confirmation in its private, device-local state. The same person can recover it in
  any browser signed in to that notebook. On stdin, the add-on receives the original
  inputs and the notebook's `confirmed` boolean and job context. For example:

  ```json
  {"query":"Beach","confirmed":false,"notebookJob":{"page":"lookup","part":"search","previous":null,"attempt":"45a66751-4649-498f-b171-e35e12867394"}}
  ```

  Atomically compare `previous` and claim the slot with the supplied `attempt` before
  starting work. If the slot already holds that ID, reply with its current state. A
  stale predecessor returns the actual current job. Use the reserved ID in the listing
  and replies. A definitive rejection can reply `failed` without creating a job. If the
  command fails without a definitive reply, a retry can carry the same ID and original
  inputs.

- `job <id>` can return
  `{"state":"ask","job":"45a66751-4649-498f-b171-e35e12867394","message":"What next?","choices":[{"id":"keep","title":"Keep this result"}]}`.
  The add-on supplies the exact job ID for working and waiting replies. The notebook
  adds a phase to live scoped replies. The browser posts `{page,part,phase,answer}`
  to `/api/addons/<addon>/job/<job>/answer`, including `file` and `fileAction` for a
  per-file button. Stop includes the phase too. The notebook accepts one Answer or
  Stop in that phase. Status can briefly return 503 if the add-on cannot confirm the
  result. A losing or stale request on a live job gets 409, and an obsolete scope gets
  404. A repeat on an attempt that already settled gets its current listed result.

- An accepted answer invokes the same action with the original inputs, original
  verified `confirmed` value, the answer, and the exact scope and operation. For
  example, a confirmed file action receives:

  ```json
  {"file":"beach","confirmed":true,"answer":"keep","notebookJob":{"page":"lookup","part":"photos","file":"beach","fileAction":"scan","resume":{"job":"45a66751-4649-498f-b171-e35e12867394","operation":"aa21a413-b839-4cc3-a026-2db343819951"}}}
  ```

  A winning Stop invokes `job <id> --stop` with `{"operation":"<uuid>"}` on stdin.
  Atomically record the operation ID with the state transition on the exact attempt
  before resuming or cancelling. If the same operation arrives again after a lost
  reply, return that attempt's current state without applying it again. A resume
  returns `working`, `done` or `failed`. If it returns `working`, the notebook issues a
  new phase and only that phase can Stop the resumed work. Keep the terminal result
  listed until a successor replaces it. The notebook deletes the saved inputs and
  intent once it verifies settlement or retirement.

## Adding and removing an add-on

Godspeed adds an add-on when asked (a chat, Settings > Add-ons, or `godspeed addon add <name|repository>`; removed the same three ways, with `godspeed addon remove <name> [--keep|--delete]`),
all through `notebook/core/addons-install.mjs`. It fetches the repository into `.godspeed/addons/<id>/`,
runs the add-on's setup from the mission control folder (`GODSPEED_WORKSPACE` names it), then its check.
An add-on in `third-party/addons/catalog.json` is added without a question; any other repository needs
the person's plain yes first. A refused fetch goes to GitHub's device sign-in and is tried again.

What an add-on promises:

- **setup** is safe to run again. Adding an add-on that is already there fetches the newest copy and runs setup again.
- **check** exits 0 when the add-on is installed and well, 1 when installed with a problem, 3 when not installed.
  It may print `Start: <words or link>`; the reply tells the person where to start from it.
- An add-on outside the catalog names its program in `package.json` `bin`; that program takes `setup` and `check`.

Removing works for a catalog entry that has a `remove` command (an argv like `setup`'s); any other add-on
is refused with "This add-on cannot be removed by Godspeed yet." Godspeed first asks whether to keep what
the add-on made or delete it too (keep is the default and comes first; a bare `addon remove` only asks).
It then runs `remove [--delete-data] --yes` from `.godspeed/addons/<id>/`, passing `--delete-data` only
when the person chose delete, then the add-on's `check`, which must exit 3. Only then are the fetched
copy and its record deleted; if either step fails nothing is deleted and removing can be tried again.

- **remove** must undo everything the add-on made active (recipe, hooks, routines, page) and be safe to run twice.
  Without `--delete-data` it keeps the data the person made; with it, it deletes that data too.

`GODSPEED_ADDON_CATALOG` (a catalog file) and `GODSPEED_ADDON_BASE` (where repositories are fetched from)
let the scenario `notebook/test/acceptance/add-ons.sh` run against a local test add-on; the same script
runs against the real Wingman with `--real`.
