# Godspeed Mission Control

A personal AI that runs on your own computer or server and works from one folder of plain files you own: your goals, notes, people, deadlines and the routines it runs for you, including a briefing every morning. It thinks with your own AI (your ChatGPT plan, or an API key from Claude or another AI company) and keeps what it learns in that folder.

Free and open source. No account with us; you connect your own AI after installing.

- **Windows:** [download GodspeedSetup.exe](https://github.com/MichaelZelbel/godspeed-mission-control/releases/latest/download/GodspeedSetup.exe) and run it.
- **Mac or Linux:** `curl -fsSL https://godspeedmissioncontrol.com/install | bash` (on a Mac, checked on GitHub's Mac test machines, not yet a whole install on a real Mac)
- **A Linux server:** `curl -fsSL https://godspeedmissioncontrol.com/server | bash` (it runs in Docker; [what it does](docker/README.md))

In use by its maintainer since April 2026. Counted in his own folder on 26 October 2026:

- **115 mornings** with a written briefing, since 4 July 2026.
- **365 decisions** written down, each with its reason.
- **181 jobs** it set itself and finished, each confirmed by a check it ran afterwards, since 13 September 2026.

Each install in detail, and what every version changed, are further down.

## About this version

Godspeed with the integrated notebook, for readers of [Teach It Once: Make AI your mission control for life and work](https://leanpub.com/teachitonce). It includes Menerio's notebook functionality: notes, collections, people, world knowledge, timeline, media, comments and memory review, alongside Godspeed's goals, chat, routines and recovery controls.

New here and not a reader yet? The first chapters are free: [download the free sample of *Teach It Once* on Leanpub](https://leanpub.com/teachitonce).

A new release comes out most weeks. I write about what my AI does for me and what I will not let it do in a free newsletter: [subscribe on Substack](https://michaelzelbel.substack.com/subscribe).

Version 2 is the current edition. The install lines on this page install the current public version, which is the branch `beta` of this repository; `main` is where the work goes on, and a change merged into it reaches nobody until the next version is released. The installers set up a new, separate folder. They do not move an existing version 1 Godspeed folder or your Menerio account.

## Workouts from Hevy

Godspeed carries the Workouts add-on. With Hevy Pro, open **Settings** > **Workouts from Hevy**, make a Hevy developer key, and connect it there. The key stays in the add-on's private state; Settings shows the imported-row count and last run, and the one hourly **Workouts from Hevy** routine appears under **Settings** > **Routines**. When taking over a standalone add-on schedule, Godspeed first proves the carried routine can import; if setup fails, Settings names the safe reason and retry time while the existing schedule stays in place. If retiring that schedule fails after the proof, the carried routine keeps running and Settings reports the removal retry. Disconnect stops that routine while keeping the tracker and its rows.

## New in 2.0.13

What is done is never called open again. If you come from 2.0.3, what stands under 2.0.9, 2.0.8, 2.0.5 and 2.0.4 below is new for you too.

- Before a message, a screen or a chat says that a reminder is still to do, Godspeed reads what you and your assistants wrote since that reminder began. When the words show that it is done, it closes the reminder, says so once and shows you the words.
- It closes a reminder only when your words are about this very thing. When you cancelled one membership and the reminder is about another, or the words do not say which one, nothing is closed: the message tells you what you said and when, and you decide.
- When a part is done, or you are waiting for somebody, the message says that instead of "still to do".
- When Godspeed could not read everything, it says "I could not check", and never that something is still to do. When the chats of one of your computers stopped arriving, it names the computer.
- Was something closed by mistake? Say so, and the reminder is back and stays open until you close it.
- Your chats reach your mission control every hour instead of once a day.
- Every word of a chat is kept: what you typed or pasted, and everything the assistant showed you. Before, answers after a finished background task, messages with a pasted text or an open file, and every second "Yes, please" were missing. The first run after the update fills in what the assistants on your computer still have.

For this, Godspeed asks the AI you connected some short questions each day. The first time it asks more, because it reads back to the day each reminder began. Without a connected AI nothing is read, and reminders work as before.

What you finish without a word in any chat, Godspeed cannot know. One sentence to it is enough ("the tax return is done").

## New in 2.0.9

Repairs, and nothing new to learn. If you come from 2.0.3, what stands under 2.0.8, 2.0.5 and 2.0.4 below is new for you too.

- The chat answers from the first message on with the AI you connected in **Settings**. When you connect another AI, your older conversations go on with the new one and keep their messages. A small AI that does not answer Godspeed's own side question about coaching talks no longer stops every message.
- The notebook is ready sooner after a start, because it reads only the files that changed. The first start after this update still reads everything once. When a folder cannot be opened for a moment, its notes stay in view.
- What a research watch finds now reaches your morning brief, with its link. A brief with news always ends with the list of its sources. The morning message about the choice of the day no longer begins with the number of an internal card.
- **Settings** no longer says that your saved AI connection could not be read while Godspeed is only restarting. A new AI is saved for the notebook and the assistant together, or for neither.
- The assistant finds your notebook again if its settings still named the old hosted one. When its own update fails, it is started again and the next night tries once more. Add-ons you switched off no longer hold an update up.
- If you installed an early version, you can connect your private copy after the update. Before, two lines that Godspeed had added itself were in the way.
- Told to add an add-on, the assistant finds the program for it on a fresh install too: there is one command now, `godspeed-notebook`.
- An add-on you added by its address shows in the menu, in the search and in **Settings**. The fields of an add-on keep what you typed, also when you close the tab at once.
- A moment you add on a person's page belongs to that person. A date made only of spaces no longer wipes a real one.
- When a birthday or another fact is refused, the form stays open with what you typed. A goal that was changed on another computer is no longer written over unseen.
- A coaching talk that needs research is prepared, and a headache you tell one computer reaches the others.
- The install page on Hostinger starts even when one saved installation is damaged.

## New in 2.0.8

- Godspeed can save the attachments of a mail from a mailbox connected with an app password, the way a new user connects one.
- An add-on can offer one file under a link that works without signing in and ends on a day.

## New in 2.0.5

- Your chat no longer tells you that one of Godspeed's own routines failed or missed its time, or that a service was down for a day or two. You see it in **Settings** > **Routines**. When only you can fix something, such as a sign-in, a key or an AI account without credit, you are still asked once.
- Every routine waits up to a minute when Godspeed is saving something else at that moment, instead of failing at once.
- A large notebook on Windows no longer stops answering. A file that was only read is no longer taken for a changed one.
- The search index gives empty space back, so the first start after the update can take a few minutes with a large notebook. Old versions of your notes are cleared by themselves. Every version of the last 90 days stays, and always the newest 20 of each note.
- Forms keep what you typed. A click beside a dialog asks before it throws words away, and a group in the trash can be brought back.
- Numbers such as 10,250 and 1.234,5 are read correctly. Pounds, inches and miles from your phone's health data are converted.
- When your AI account has no credit left, Settings says so, instead of asking you to check the model name.
- The spending check speaks up again when a balance cannot be read, and the long chat with your assistant is tidied at night again.
- After signing in, a link to an add-on's page opens that page instead of saying it is unavailable.
- Security repairs from a full review of the code: for servers, for keys you give to other programs, and for paired computers. A lost or stolen computer can be removed.

## New in 2.0.4

- **Remember what you said** works again in a notebook with many saved facts, where it had failed every night. The messages that waited are read over the next nights, oldest first.
- **Remember what you said**, **Nightly day log** and **Now note** wait up to a minute when Godspeed is saving something else at that moment, instead of failing at once.
- The assistant's own update at 04:15 waits for the next night when a job you gave your assistant for a fixed time is running or starts within the hour. After seven such nights it goes ahead, unless one is running. Godspeed's own routines, such as the morning briefing and the day log, do not hold it up. When a new version of it does not work and the earlier one is put back, you see it under the bell in your notebook, not in your chat.
- Telegram stays quiet when the assistant restarts, now also on a computer without Docker.
- A scheduled message no longer starts with a technical line about a backup AI.

## New in 2.0.3

- Every chat now starts with a short note of what is going on: deadlines past their last day, what comes up in the next 7 days, goals that need a look, and what the last days left open. Godspeed writes it new every night, without AI. Claude Code and the Telegram assistant read it, and Codex too once you have trusted its hooks.
- A day log every night: one page for each day you chatted, in the notebook folder **Day log**, with what you decided, what got done and what is still open, from both sides of your chats. Each line ends with the code of the chat it comes from.
- The weekly review lists problems first: deadlines past their last day, busy or double-booked days, and pages that need an update.
- A page about something that changes keeps what is true now on top and its dated history below. Claude Code and Codex refuse an edit that changes or deletes a history line.
- If you built your mission control yourself, both nightly routines wait switched off in **Settings** > **Routines**. Claude Code and Codex read the note and guard the history there only after you add the two hooks to your own settings files; the Telegram assistant reads the note without them.

## New in 2.0.0

- The first stable version. Nothing new to learn: it carries the morning brief fixes of the last betas and the search over past chats, and the version now reads as a release, not a beta.
- The daily planning job can no longer be stopped for days by one cut-off answer of its reviewer.
- The server image of a public version now carries its version number and `stable` as tags.

## New in 2.0.0-beta.48.6.1

- News whose publisher dates it a little ahead of your clock is no longer left out of the brief.

## New in 2.0.0-beta.48.6

- The morning sticker arrives right above your morning brief, once a day, and only with a real brief.
- The morning brief always arrives as a real brief, never as an error message. When its AI fails, it tries once more and then writes the brief without AI, and a news area with nothing relevant gets one plain line.

## New in 2.0.0-beta.48.5

- A fresh install no longer gets stuck for minutes on its first goal while the assistant's own updater runs. A Hermes installed or changed today is left alone until the next scheduled update at 04:15.

## New in 2.0.0-beta.48.4

- **People** shows matching facts once, keeps their sources, and flags conflicting answers. Basic details, web links, and open topics are easy to find.

## New in 2.0.0-beta.48.3

- The morning brief is no longer thrown away when your notebook's AI tags one of its source notes while the brief is being written, and a message that was delivered is never sent a second time.

## New in 2.0.0-beta.48.2

- **People** shows notes linked to the selected person and leaves trashed notes out.
- **People** chat drafts replies from the recent conversation, keeps your corrections, and can suggest an example when you’re choosing to wait.
- You can connect individual Discord DMs as a read-only source for People chat. Discord starts off. [Set up the optional Discord source](docs/chat-design.md#discord-as-a-people-chat-source).

## New in 2.0.0-beta.47.1

- Reviewing a drafted reply to someone in People now judges only the draft's own wording against the actual conversation (the incoming message you quoted and a correction you gave, kept even in a long conversation), instead of risking a rewrite into something you already ruled out; when too few drafts pass, you get the ones that did and a short note rather than fewer than you asked for with no explanation.

## New in 2.0.0-beta.47

- Drafting a reply to someone in People now grounds and reviews it the same way whether or not your assistant's own model is connected, sees a correction or dropped topic you gave earlier in that conversation during review too, and recognizes an actual draft (in German, on a follow-up, or after you supply the missing message) without relying on English phrasing.

## New in 2.0.0-beta.45.5

- Related Notes on a person's profile shows notes linked to that person. Notes in the trash stay out of the list.

## New in 2.0.0-beta.45.4

- After an update, your assistant's chat starts again on its own when the update changed one of its add-ons, so what the update brought (like the stickers of 2.0.0-beta.45.3) works right away. It finishes the replies it is writing first, and the update does not wait for it. Until now the chat kept the old add-ons until it was restarted for another reason.

## New in 2.0.0-beta.45.3

- Telegram stickers come with every server, switched on, with the Speedy set. When a reply ends with a sticker, you get the sticker itself and never a code in the text, and the reply still comes in the language you wrote in. If you installed the sticker add-on by hand, Godspeed takes it over and keeps your settings.
- In Telegram, the morning brief comes with a "good morning" Speedy, and a yes-or-no question with buttons comes with a "Do you copy?" Speedy, sent silently just before the words so your phone buzzes once.
- **Settings** > **Stickers** (shown once Telegram is connected) lets you pick Speedy, Bit or Mochi, or switch stickers off. While they are on, a reply that says a job you asked for is finished ends with the "done" sticker.

## New in 2.0.0-beta.45.2

- The notebook's trees remember which sections you opened: open Favorites in the notes tree, go to People and back or reopen the app, and it is still open. The same for every folder, the people tree's groups and each collection's sections; a section you closed stays closed. This is kept in the browser you use.

## New in 2.0.0-beta.45.1

- The line that says how many things the brief left out is clearer in every language ("Not shown here: 6 more from today; ask me and I'll tell you"), and it can no longer cost you the whole brief.

## New in 2.0.0-beta.45

Fixes to the morning brief on a notebook that has been used for months.

- The brief now gets your mail and your calendar even when you have many saved goals with long histories. Before, those goals could fill all the room and leave the mail and calendar out.
- The brief's checks now know which lines Godspeed writes itself, such as your reminders and the next step for a goal, so a good brief is no longer replaced by the short "could not be written" note.
- A reminder past its last day says the right number of days.
- The observed state line uses a copy up to a day old, so it no longer says "not available right now" on most mornings, and a quiet area says "Quiet" once.

## New in 2.0.0-beta.44

A new morning brief.

- It reads your Gmail and your Google calendars (you give each calendar's secret address once), and LinkedIn from LinkedIn's own emails, and tells you each thing once.
- It reads the news in the areas you name, checks each story at its source and says what it means for you, with at most three choices and one recommendation.
- Answer a choice with its button in Telegram or with its number.
- It comes at your hour, in your time zone and in your language: 13 languages. A brief that comes late after your computer was off says so at the top; one you start yourself never does.
- Every brief ends with what it read and what it could not read. A brief that fails, or that Telegram does not confirm, tells you in one plain sentence what to fix.
- The brief as sent stays on your computer for 30 days and is never synced.
- Telegram is set up by scanning a QR code. Setup asks the brief's questions and sends you a first brief at once; if you already use Godspeed, it asks you once for your calendar's secret address.

## New in 2.0.0-beta.43

Fixes from a second code review.

- The assistant changes your rules and who it is only after you said yes to that exact change in a message of your own, so text it reads in a mail or on a web page cannot change them. Rules it adds for you wait for your yes too.
- A new Docker server's bot answers only the person who opens the start link the server prints when it starts, not whoever writes to it first.
- Sync sends your notebook only to the repository you connected last, and a computer joining your notebook keeps its own pages and asks you which version to keep where they differ.
- Food you track in the chat is saved on a new device too.
- One reminder page the daily check cannot read no longer stops your other reminders or the morning brief, and a snooze lasts until the day you said without changing later repeats.
- Routines run only on the machine you chose for them, so moving them no longer makes every message arrive twice.
- Nightly backups leave out the assistant's undo archive, and an update of the assistant that was interrupted no longer blocks every later one.

## New in 2.0.0-beta.42.2

Installs that update now move to Hermes 1.0.

- Godspeed read Hermes' old date-named releases as newer than Hermes 1.0 and kept waiting until it was tested with them, so an install that updated stayed on its older Hermes. It now skips those names, and an update takes Hermes 1.0 like a new install does.

## New in 2.0.0-beta.42.1

The Telegram bot on the Docker server keeps answering after you name your city.

- Naming your city restarts the Telegram connection for the new time zone. Under Hermes 1.0 the bot then stayed silent; it now comes back by itself, without a "shutting down" or "Gateway online" message in your chat.

## New in 2.0.0-beta.42

Fixes from a code review.

- The notebook can no longer be crashed by one bad request, no page can change your settings by sending a form, guessing your password from many addresses is slowed while addresses you signed in from before are never kept out, and AI-written text on the Goals page and in group briefings can no longer load pictures from other sites or run links.
- The computer link can no longer be crashed by one bad request, the assistant's browser on your computer cannot reach your router or other home devices through addresses written in IPv6 form, and the browser commands that could read your sign-in cookies or your files are refused.
- Saving a chat no longer stores a full extra copy of the conversation each time, and older versions of saved chats are trimmed after two days, so long chats stop slowing the notebook down.
- A Docker server update that fails, even after the new version started, leaves the server running the version it had and can still update later, and the older Docker install line installs the version everybody gets instead of the newest untested one.
- The daily disk cleanup no longer deletes files in temporary folders that were restored or read recently, and keeps /var/tmp entries for 30 days.
- The Docker server edition now runs Hermes 1.0, like every other install.

## New in 2.0.0-beta.41

Hermes 1.0, and Hermes updates that happen.

- Godspeed works on Hermes 1.
- One place in the product names the Hermes release this Godspeed was tested with, v1.
- The Docker server's image is built on the Hermes 1.
- The updater takes updates again: it waits a week from the day your Hermes fell behind instead of waiting for a release that is a week old; it moves to a new main version once the Godspeed you run names that version as tested; and Settings says in one plain line why an update is waiting, if one is (ticket 05).

## New in 2.0.0-beta.40

Ask before sending.

- On an add-on page, "Discuss with Godspeed" and the page's chat button open the conversation with a suggested question waiting in the message box, and nothing is sent until the person sends it.
- An add-on's steps can be clicked: a step that names an action is a button, going back always works, and a step that cannot be reached yet is greyed out with a line saying why.
- The drag-and-drop My apps board: three sections, an app moved by its handle with a mouse, a finger or the keyboard, and an editor per app.

## New in 2.0.0-beta.39

Plans in pieces.

- A shipped recipe, `plan-release`, that any Godspeed user can ask for ("plan the next release of my app").
- A person clicked on an add-on page (the Wingman's Dates and People pages) opens on the tab the add-on asks for, the Conversation tab, and the add-on's line about that person and the app they came from show beside the name.

## New in 2.0.0-beta.38

Clear add-on conversations.

- A live add-on refresh never scrolls the page back to an old anchor.
- Field help sits below the field and reads "Discuss with Godspeed".
- A suggestion says which field it would change and that the page has not changed yet.
- The focused conversation answers the content question, recommends the useful structure itself, stays on the chosen field and answers in the page language.
- An add-on action can offer a few literal next choices, and a person in a people list can open a discussion that stays bound to that person.

## New in 2.0.0-beta.37

Add-ons inside the notebook.

- **An add-on with pages gets its own entry in the notebook's menu.**
- **Every field on those pages has Godspeed's help, the way a note has, except a field whose text lives in a hidden note.** Such a field is private: Godspeed does not read it or draft for it, and it can only be edited by hand.
- **Godspeed leads you through a page.**
- **Pictures and slow work run smoothly on those pages:** upload, see and keep pictures, and buttons that take minutes show their progress and keep their result after a reload.
- **The new pages work the way items 1 to 3 promise** (added 2026-11-29 by Mission Control as a bug item inside the approved scope): the factory's checks found six faults in them on main, among them a guided walk that sometimes writes no draft and a phone menu that stays over the page; they are fixed before the release reaches Michael's server.

## New in 2.0.0-beta.36

Add-ons on request.

- **Adding an add-on is one sentence or one button.**
- **Removing an add-on is just as short.**
- **An add-on's own page opens from the notebook, on every kind of install.**

## New in 2.0.0-beta.35

Finishes the first day.

- The first-day helper only says the first piece of work is ready after it has actually checked it, and it keeps a usable next step even when the AI formats the brief differently.
- Updating over the first edition on Windows leaves a single "Godspeed Mission Control" entry in Apps. A restorable copy of the old entry is kept in the setup log folder, and choosing "keep both" removes nothing.

## New in 2.0.0-beta.34

First day follows through.

- A new person's first day reliably produces checked work and a brief that names the goal it is working toward.

## New in 2.0.0-beta.33

Keeps what you add.

- The "browser blocks site data" notice can be closed, reads plainly, and never covers a button you are trying to press.
- The Home page's AI card says the same thing about the AI as the rest of the notebook, and stops asking for the model list every second.
- A date that does not exist, like 30 February or "soon", is refused with a plain message instead of being saved and shown as Undated.
- Pressing Run now on a paused routine shows the refusal next to that routine.
- A "Remember what you said" routine added to an older notebook first runs the next night, and shows in Settings without a reload.

## New in 2.0.0-beta.32

Clear first day.

- The factory can reliably check the talk-preparation and other previously unreachable journeys.
- A person's details page is usable on a phone held sideways, with one properly sized scroll area.
- A group can add somebody new without leaving the group first.
- Asking for today's brief before one exists explains that and offers to make one.
- The empty Recent People card no longer shows an old heart symbol.
- My Profile does not use a red warning dot for an incomplete profile.
- An expired sign-in link looks like the notebook's chosen theme.
- A new person's first morning reliably produces checked work and a saved brief that names their goal.

## New in 2.0.0-beta.31

Unstuck.

- **When the AI fails or comes back, Godspeed says what really happened and recovers by itself.**
- **A note's chat and its pop-out window keep each other's messages**, with no repeated "history was not saved" warnings.
- **"Today's brief" asked in the chat is the same brief the morning saved**, every sentence that passed the check included, however often it is asked.
- **A notebook on your own computer has a Sign Out that works**, instead of a server setup screen asking for a code.
- **The video add-on installs on a server whose package list is a few days old.**
- **Small things you see:** long names wrap instead of being cut off, every form field is named for screen readers, and Settings > Routines lists "Remember what you said" so it can be run from there.
- **New: your chat history with someone becomes moments on your timeline.**

## New in 2.0.0-beta.30

Nothing to waive.

- **Telegram answers in the language of the message.**
- **Asking for a coaching talk in the notebook's chat opens it** instead of an error.
- **Right after a background report, "what is this about?" is answered from what the report said.**
- **A fresh server's first morning brief is built from the person's first goal alone**, with no records they never made.
- **The notebook starts even when its saved AI connection file is damaged.**

## New in 2.0.0-beta.29

Every lane busy.

- **The AI status never says "ready" right after a failed check.**
- **A refused AI key is shown as a key problem with a next step, not as an outage, everywhere the AI's state appears, and an open chat catches up within about five seconds.**
- **A prepared coaching talk opens ready on a normal install.**
- **A yes-or-no question left unanswered for six hours gets one reminder, never a second.**
- **An update keeps the nightly chat tidy-up running for a person whose chat is on Telegram.**
- **The Add moment dialog on the Timeline lets the person attach someone they already know.**
- **A background notice no longer ends with a "stop" hint for an unrelated job.**
- **Every add-on Godspeed carries is exactly the version its own project released, and the video add-on's setup installs its animation tool.**
- **Godspeed calls a piece of daily work ready only when a check of its content passed, and the morning message no longer lists approvals that already closed.**
- **Godspeed tells you once when today's AI spending on your OpenRouter key passes your daily limit, or when your credit is about to run out**, with both amounts in Settings.
- **Tell Godspeed a web address you want, and it tells you the moment it can be registered.**

## New in 2.0.0-beta.28

three things Michael's server has done for him privately every day for months move into Godspeed for every user (rule `same-godspeed-as-every-user`), and his server then drops its private copies.

- **The coach installed with Godspeed is exactly the coach its own project released**, so a coach update can no longer silently undo a fix.

## New in 2.0.0-beta.26

Godspeed stays steady and says what is true.

- **A Timeline moment can be linked to a person who already exists.**
- **The screens and the starter files stop promising what Godspeed no longer does**: deadline reminders beside the morning brief, pictures in the GitHub copy, the book's ready-made skills from the public line.
- **The notebook's building blocks get their security fixes again, and a restart keeps working.**
- **The Hostinger one-click button installs the current public version and follows every release by itself.**

## New in 2.0.0-beta.25

Voice notes work without a paid key, and the morning briefing is the same wherever you ask for it.

- **Voice notes are understood without a paid key, in the language you speak.** A native install now sets up the local transcriber, as the Docker server already did, and leaves the language on automatic, so a German voice note comes back in German, with or without ElevenLabs. A language you chose yourself in Settings stays. Where a computer cannot get the local transcriber, Settings says plainly that voice notes need a key there.
- **"Today's briefing" asked in any chat is the saved morning briefing**, with its next step and Charm Challenge line when the saved one has them. No chat makes up a briefing of its own.
- **Adding a moment by hand can add a new person**, also when People is still empty. Enter on a partly typed name picks the person who already exists; a new person is made only by choosing "Add ... as a new person", or by Enter when nobody matches.
- **A large picture or PDF that stayed on one computer explains itself on the other.** A file over the 50 MB travelling limit shows a placeholder in the note, the media library and previews on every other computer, saying which computer has the original and what to do: open it there, or make it smaller so it travels. Never a broken image or a bare error.

## New in 2.0.0-beta.24

Godspeed no longer leaves you empty-handed when one of its own safety checks refuses what the AI wrote, and your pictures and PDFs travel with your notebook.

- **A coaching talk always starts.** When the AI's first reply misses the prepared opening, Godspeed asks once more, and if that misses too it opens the talk from the prepared record itself, never an error instead of a talk.
- **The morning brief always arrives.** A sentence the source check refuses is dropped, and the brief is saved with what passed.
- **Pictures and PDFs travel with the notebook.** Each one of 50 MB or less is kept in the private GitHub copy beside your notes, so a new computer or server shows every picture. A larger file stays on its computer and the media library says so. After the update, the media already on your computer is added to the copy once.
- **The first day's work finishes** on a fresh Docker server, or says why it stopped.
- **Short English replies on Telegram stay English**, even when the AI slips in a German word.
- **Update now's proof works again** right after a release.

## New in 2.0.0-beta.23

Godspeed can update itself, a question on Telegram is one message with its buttons, and your assistant gets the safeguards its maintainer uses. This release also carries everything built for 2.0.0-beta.21 and 2.0.0-beta.22.

- **Update with one button, or automatically.** **Settings** has an **Update now** button, and `godspeed-update` is one command, that bring Godspeed to the newest stable release. You can also let it update itself at a time you choose, or pause that. On the Docker server the button shows the line to run instead.
- **A question from background work is one Telegram message with its Yes and No buttons.** A plain yes, typed or pressed, answers the step that is waiting. Reports from background work speak in plain words, only about what you can decide, one thing per message, and never ask you to type a code.
- **Safeguards for every assistant.** Your assistant asks itself once whether it is really finished before it gives up or hands work back. It never hands you a page or a message with blanks to fill in. It may draft posts but never publishes, schedules or queues one on a social platform in your name. A promise on a clock ("every Sunday") is written down and run, and a missed one is named at the top of the morning list. No new folders or files appear at the top of your mission control unless you named them.
- **The journal knows when things happened.** "An hour ago", "at 11" or "yesterday afternoon" is recorded as that time, and every finished journal task also becomes a moment in the notebook's timeline.
- **You choose how a new rule is added:** on its own, or shown to you first. A short rule that repeats one you already have is offered as a change to it.
- **The Telegram chat no longer goes silent when the assistant program under it changes:** it restarts onto the new code and keeps answering. It also answers an English message in English again.
- **Coaching talks and a changed rhythm.** A rhythm you changed on purpose no longer makes the dropped day a talk day. When a change you did not ask for dropped a talk day and the last talk got no reply, the new talk opens from its preparation and the unanswered one is filed as not held.
- **The morning brief** keeps its items, tells only fresh news, checks whose trip it is before it says "you", and holds back proposals you declined or postponed.
- **Linux on a server without a screen** gives an address that opens from another device, with HTTPS, as the server installer already does.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.20

Workouts from Hevy come with Godspeed, what you told it during the day is remembered overnight, and Godspeed keeps its assistant program current.

- **Workouts from Hevy, for anyone with Hevy Pro.** Connecting needs Hevy Pro. In **Settings**, **Workouts from Hevy**, paste your own Hevy key. Godspeed checks it with Hevy, says so there if Hevy refuses it (and keeps nothing), keeps it in the add-on's private folder, makes a **Workouts** tracker with one row per workout and every set, brings in your workouts so far and then updates them once an hour as a routine, **Workouts from Hevy**, listed in **Settings**, **Routines**. A workout you change in Hevy changes its row on the next run, and one you delete in Hevy loses its row, unless the row holds something of yours (a comment, a cell you changed): then it stays, and its Workout cell says "(deleted in Hevy)". Disconnecting stops the routine and keeps your tracker, rows and key file. If you used the standalone Workouts add-on before, Godspeed proves the carried routine's first import before retiring the add-on's own hourly timer. If setup cannot create that routine, the timer stays; if the timer cannot be retired after that proof, the routine keeps importing and Settings says why retirement will retry.
- **What you said becomes what Godspeed remembers.** A new routine, **Remember what you said** (03:40, listed in **Settings**, **Routines** with its own Pause switch), reads the messages you typed to your assistant that day, asks your own connected AI which lasting facts about your life they contain, and files each one as a dated fact or event with your exact words and where you said them as its source. A new fact closes an older fact filed by this routine when it replaces it, and nothing is deleted. Facts you entered yourself remain current for you to resolve. Anything whose quote is not word for word in your message is refused, machine-written prompts and messages that start with "track" are skipped, and an install with no AI skips the night quietly. On an install that adopted an existing folder it is a switch that starts off.
- **Godspeed keeps your assistant program current, and safe.** On an install where Godspeed set up the assistant program (Hermes) itself, on Linux and on a Mac, Godspeed checks once a night for a stable release at least 7 days old of the same major version, installs it with Hermes' own updater, and then checks that the chat service came back, the program runs, it can list its routines and your AI answers. If a check fails it goes back to the version before, checks that the program, its routine list, its plugins and the chat service work again (your AI is not asked a second time when its answer was what failed), and tells you once in plain words in the notebook; a failed release is not tried again for 30 days. **Settings**, **Assistant updates** turns it off. The Docker server and Windows are not changed.
- **A routine that missed its time or keeps failing is told once.** The daily connection check now also looks at your routines. At most once per check you get one grouped message about routines that did not run when due or failed their last two runs, told once per spell and closed by the routine's next good run. Paused routines, routines made today and failures caused by your AI's sign-in say nothing.
- **A routine that cannot be set up keeps its error and backs off.** When Godspeed cannot set up one of its background routines (such as the nightly cleanup or the notice sender), it keeps the reason on that machine, tries again less often instead of every minute, and after three failures puts one notice in the notebook's bell that names what could not be set up and says what stopped it. The notice closes itself when setup works.
- **A morning brief is not lost when its own checks reject the drafts.** When both of your AI's drafts fail the fact or reader review, Godspeed now saves a short note built only from facts it can show, with one concrete next step, instead of nothing; the rejected draft and the reasons are kept privately for repair. A draft that passes is unchanged, and an install with no AI still says so.
- **A coaching talk you ask for in chat only starts once its record exists.** When you ask your assistant to start one of your coaching talks, Godspeed writes the talk's record first and answers only when that record is open and complete, instead of replying without one.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.19

Your server looks after itself, your deadlines can close themselves, and a day that is not over is never judged.

- **A server warns you before its disk is full.** On a server, the daily connection check also looks at the disk. At 85 percent full or more you get one message with how full it is and the three biggest folders, and a deadline that closes by itself once the disk is under 80 percent. Between 80 and 85 percent nothing changes, and a repeat check at 86 percent says nothing more. A computer is not checked this way.
- **Old working files are cleared every night.** On every install, a new routine, **Nightly cleanup** (02:45, no AI, listed in **Settings**, **Routines** with its own Pause switch), removes your assistant's old request dumps and session transcripts, and your routines' old run files, once they have gone untouched for 30 days. The files of a chat your assistant still lists are kept, and so is the undo copy of a change the work routine made.
- **The night chat tidy-up is back.** Once Godspeed has made the starting routines of an install it set up, and a chat app such as Telegram is connected, it also adds **Night chat tidy-up** once, listed in **Settings**, **Routines** and running at 01:30 on your clock. If you connect the chat app later, it is added then. It summarises a long, idle private chat with your assistant before you are waiting for a reply, without an AI of its own, and it sends nothing to the chat app. An install with no chat app gets none. A tidy-up you removed stays removed, and one you paused or changed stays as you left it. An install whose assistant already had routines of its own when Godspeed looked, and a mission control you moved in from outside Godspeed, keep what they have and do not get it.
- **A deadline can close itself.** Besides your word and a file being written, a deadline can now close when a key of that name in your key store is replaced (Godspeed remembers only a one-way fingerprint, never the key), or when the daily connection check finds a connection working: your AI, Telegram, GitHub, Gmail, your mission control's own mailbox, the phone's health data or your server's disk. "Renew the key" and "reconnect Telegram" no longer wait for you to say you did it.
- **A phone day that is not complete is unknown.** The morning briefing and the health talks treat a day built from your phone's data as unknown until its last measurement (not counting sleep) is after 21:00. Until then, totals are given as so-far values with the time the phone stopped, today is never judged, and no shortfall advice or weekly miss is made from them. A value you enter by hand settles that measurement for the day, and so do the Food tracker's totals.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.18

Your phone's health data reaches your server, and a tracker can count a kind of mail.

- **Health data from your phone, on a server install.** Set the iPhone app Health Auto Export to send its data to a private address (a REST API automation, JSON format) and your server keeps it as day records: steps, distance, energy, food, sleep, weight and workouts. Your morning briefing and your health talks read them. In **Settings**, **Health data from your phone** shows the address to paste into the app, once you are signed in on your server's https web address, and a button that makes a new address and stops the old one at once. A server without an https address says it needs one first, and a Windows or Mac notebook says the phone needs the server install. Where a phone value and a CSV value exist for the same day and measurement, the one written last is used. The raw uploads stay on the server for 30 days, are never synced or backed up, and neither the address nor your health values appear in the logs.
- **Bring history over from another receiver.** `health import FOLDER` builds the same day records from the old lines of a receiver you used before. On Docker, copy the folder into the volume and run `docker exec -it --user hermes godspeed node /opt/godspeed/kit/notebook/bin/godspeed.mjs health import <folder>`.
- **The daily connection check watches the phone.** After the first upload has arrived, the check reads when the last one came. If your phone has sent no health data for 36 hours, you get one message and a deadline that closes itself with the next upload. It reads a note kept on the server and never calls your phone.
- **A tracker can count a kind of mail.** Tell your assistant in the chat which senders and subject words to count, for example shop orders or replies to applications. It asks once, with the number from the last 30 days, and saves the rule when you say yes. From then on a daily routine, **Mail counts** (04:30, listed in **Settings**, **Routines** with its own Pause switch), adds one entry for each matching mail on the day it arrived, and never counts one twice. It reads only the sender, the subject and the date, never the text of a mail. You can change or remove the rule by asking again; entries already counted stay. If the mail connection is missing or refused, nothing is counted and the daily connection check tells you.
- **A refused oversized phone upload no longer leaves a connection open on the server.**

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.17

A plain yes is enough, and Godspeed tells you when a connection needs your sign-in.

- **Answer a waiting step with yes or no.** When something your assistant started in the background needs your say-so, it asks one question in plain words. Reply "yes" or "no", in the notebook chat or in your private Telegram chat, and that is the answer. You no longer type a command or copy a code, and `/approve` is gone. With two questions waiting, your assistant asks in words which one you mean. With nothing waiting, "yes" approves nothing.
- **Yes and No buttons on Telegram.** The question of a waiting step arrives with Yes and No buttons. A press answers only that question. A second press, or a press after you already typed your answer, changes nothing and says so.
- **Fewer questions to begin with.** Before it asks, Godspeed checks the question. A step it can simply do, such as restarting its own gateway, is done quietly. A question you already answered is answered from your earlier decision, unless you gave that decision an end date and it has passed, or the step changed since. An optional extra step that clearly fits what you allowed is done, or dropped, and never asked. Anything that reaches outside, such as sending or buying, is always asked.
- **A daily connection check.** Early every morning, before your briefing, Godspeed makes one harmless call to each connection you set up: the AI your routines and chat use, Telegram, the GitHub sync, Gmail, and the mission control's own mailbox when a tracker rule uses it. If a sign-in or key is refused, you get one message and a deadline, and the deadline closes itself the first day the connection works again. Any other failure is reported only when it happens two mornings in a row. It also reads Hermes' own list of your routines without making a call, and tells you once when an enabled routine on an interval or a cron schedule Godspeed creates did not run when due, or failed twice in a row. Other Hermes cron schedules do not create a missed-run notice, though their repeated failures still do. On a server it also tells you once when the disk passes 85% full. When everything works, nothing is sent. It is a new routine in **Settings**, **Routines**, on when Telegram or Gmail is connected, a tracker has a mail rule, a phone upload has arrived, another routine is active, or this is a server install, and paused when none is. The nightly cleanup is scheduled on every installation before any goal; because of the connection check, a first goal leads to eight other routines, joining the original seven at the notebook's next scheduling round.
- **A mission control that Godspeed did not create can use the routines too.** If you adopted a mission control that was not made from Godspeed's starter, it now gets Godspeed's own notice sender, so a waiting step's question and a connection notice reach you. Its goal-dependent routines are listed in **Settings**, **Routines**, all off, under a line saying the mission control was adopted. Switch on the ones you want. The mandatory nightly cleanup is already scheduled; pause it directly in **Settings**, **Routines**. An update never switches one off.
- **A talk you ask for on a talk day opens that day's talk.** When you ask for an area's talk in the chat on its talk day, and an earlier talk of that area is still open with no reply from you, the earlier talk is closed as not held and today's prepared talk opens. The opening says so in one sentence. A talk you replied to is never closed this way. On a day that is not a talk day, an open talk is still continued.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.16

Coaching talks arrive prepared, and a talk that is not prepared says so.

- **A talk's open questions are worked on all week.** When a talk ends, the coach writes down what the next one has to answer: a question for each goal the area serves, and one for each thing you promised, corrected or asked it to look into. Until the next talk, the nightly goal research works on those questions, reading the area's own sources first (experts and newsletters; communities only as leads to check, never as proof), and the preparation says for each question what was found, what was ruled out and what is still open. Ask in a talk for something more to be looked into and it joins the questions; say "add this newsletter to the health sources" and the research reads it first.
- **A second AI checks the preparation.** Where a talk's area names research topics, the list of pages the preparation read comes from your assistant's own record of the run, never from the AI's word, and a second AI that did not write it checks it: every research topic and every goal the talk serves, good options it missed, and findings against it. Each suggestion keeps its source, its measured effect, its limits, its cost and an experiment you could try, and each one turned down keeps its reason. A preparation that fails the check is tried again with what the check found; after three failed tries in a row, a repair item tells you. Until now a talk on such an area could never open prepared.
- **A talk that is not prepared says so.** When its preparation is missing or did not pass the check, the talk opens with one short sentence saying so and why, and it never claims how long or how widely it researched. In a talk, ask "what did you research?" and it answers from what the preparation recorded.
- **"Today's brief" in the chat is your morning briefing.** Ask the chat for "today's brief", "my brief" or "the brief again" and you get the briefing the morning made, with your Charm Challenge line and without a sentence that breaks your writing rules. If none was made yet today, it is made once; asking again makes no second one, and the morning does not send you one you already read in the chat. Until now the chat wrote a different brief of its own.
- **The Charm Challenge asks every time.** When you vent at your assistant, the program, not the assistant, decides to ask "Back to 21? Yes / No", once. On Telegram the question comes as its own message with Yes and No buttons; elsewhere it ends the answer. Until now it sometimes did not, because the assistant had to copy a long conversation code into its command.
- **Messages Godspeed sends on its own are kept in the chat.** Every message a routine sends you, on Telegram or in the notebook, is saved in the chat, so you can reply "what is this about?" and your assistant knows what it sent you that day. A notice, such as a failed backup, is written in your assistant's usual voice, one notice per message, and is sent once even when two routines run at the same time. A message that cannot be saved is not sent, and the routine says so.
- **No GitHub sign-in window out of nowhere.** When this computer is not signed in to GitHub, Godspeed's own Git work no longer opens a sign-in window or stops to ask for a username. Instead you get one notice a day saying that what this computer saves stays on it, and that **Connect record sync** in the notebook's Settings signs it in.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.15

Six things that were wrong for people using Godspeed are fixed.

- **Telegram answers in the language you wrote in.** Write in English and the answer comes in English, write in German and it comes in German, even when the AI drafted it in the other language. A short message ("Danke", "Thanks") gets the language of your recent messages, and when those do not tell, the language set in your add-ons' settings. When you ask for a language ("answer in German"), that wins. Scheduled messages are left as they are.
- **An older Windows install moves to the plain folder names.** If you installed before 2.0.0-beta.11, this update moves `Godspeed Mission Control Full Alpha` and `Godspeed Mission Control Full Alpha State` in your local app data folder to `Godspeed Mission Control` and `Godspeed Mission Control State`, with everything in them, and points the Start menu, the scheduled tasks and the uninstall entry at the new place. If a file is in use, your install keeps working where it is and the next update tries again.
- **Smaller repairs.** A rule you removed on **Godspeed's brain** is listed under **Removed rules**, with its earlier versions and **Bring it back**. A deadline you mark done or drop shows in the timeline like any other moment. A second computer joined through your private GitHub copy alone gets everything, because the first computer's first sync now fills an empty copy by itself. When your assistant has no AI of its own, the chat names the Settings box as Settings shows it.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.14

Your morning briefing arrives even when one sentence breaks your writing rules, and the chat tells you what to do when your AI does not answer.

- **One sentence no longer costs you the morning briefing.** When a sentence breaks a writing rule of yours in `profile/voice.md`, Godspeed cuts that sentence and sends the rest. A line it has to carry word for word, such as your Charm Challenge line, is left out when it breaks one of your rules, and a repair item tells you which line and why. Until now the whole briefing was dropped that morning.
- **A failed chat request says what to do next.** "The AI request failed" now gives your AI company's own reason when it sent one, and tells you to check the AI connection in **Settings** and try again. When the AI you connected in Settings was not set up for your assistant, because **Use it for the daily routines and the chat too** was unticked, the chat says so and how to fix it, instead of failing on your first message.
- **The timeline opens when a contact has no name.** A person saved without a name made the timeline show its error screen. Such a person now shows as "Unnamed person" and can still be picked, and the record stays as it was.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.13

Godspeed keeps your 21-day Charm Challenge, and a fresh install hands your assistant a shorter list of skills.

- **The Charm Challenge is built in.** Say "start the Charm Challenge" and Godspeed counts the 21 days for you: one line in your morning brief, a card on the Trackers shelf, and the record behind it. When you vent at your assistant it does the work you asked for first and then asks once, "Back to 21? Yes / No" — and it never starts your count over without your yes.
- **No video skills unless you want them.** A fresh install no longer copies twenty-five skills for making and finishing video into your skills folder, so your assistant has a shorter list to choose from and picks better. Set up the video add-on and you have all of them. When you update, only the copies Godspeed itself put there and nobody changed are taken away: one you edited stays, and an install with the video add-on keeps every one.
- **Your notebook names the thing instead of saying "page".** What Godspeed knows about you is listed by each file's own title, "My projects and priorities", on the screen and in what your assistant is told, so it never calls it "profile page 3" to you either.
- **A server install with no notebook has its reminders back.** On the Docker image, which is what the one-line server installer and a Hostinger reader get, the last version had quietly left you with no reminders at all: every reminder command refused, the morning brief said nothing about your days, and nothing closed a key that had been renewed. It works again, and the check that would have caught it runs from now on.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.12

Your reminders travel between your computers by themselves.

- **A reminder you close on one computer is closed on every computer.** Reminders and their closings now live in your notebook, so they travel with every note, through the same sync and the same conflict handling. Nobody saves anything by hand any more: before this version a closing could stay on the computer it was made on while the morning brief on another kept asking about something you had finished.
- **A reminder is a page you can read.** Each one is a page under `Deadlines/` in your mission control folder, carrying what done means, what slipping costs, its days and its log, so you can read and edit it in Obsidian or any editor. A closing or a drop is a moment on your notebook's timeline, with the evidence you gave.
- **Nothing you see changes.** The same reminders, the same days, the same wording, the same loudness, and still one calendar entry each. Your reminders and their closings from before are taken into the notebook the first time you start this version, with nothing lost, and the old files are kept in `archives/`; where your mission control is a Git repository of your own, they are left untouched with one note beside them saying where the reminders are now.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.11

What you meet in your first hour is cleaned up.

- **No dead end when you ask for your own browser.** Asked to use a browser on your computer with your logins, your assistant now says plainly that this is not available yet and offers its own browser for public pages. It no longer sends you to a setup question that does not exist any more, and neither does the Telegram welcome on a new server.
- **No "Full Alpha" in a new Windows install.** A new install keeps its program in `Godspeed Mission Control` and its data in `Godspeed Mission Control State`, both in your local app data folder, and its scripts have plain names. An install made before this version keeps its folders and keeps working; a later version moves them.
- **`NOTEBOOK.md` instead of `FULL-ALPHA.md`.** The note at the top of your mission control folder has a plain name. A folder you share between computers through Git keeps the old name for now, so a computer that is not updated yet never loses it.
- **Servers say only what is true about email.** The server installer and the Docker image check whether a mailbox is connected before they say anything about email, name no book chapter, and no longer point to a Menerio import page that a server does not have.
- **Small things.** `mc-search` no longer mentions Menerio. **Open the Windows assistant** shows only on Windows. `mc-research`, `mc-check-built-on` and the other commands print in PowerShell. The notebook installed as an app from Chrome or Edge is called **Godspeed Mission Control notebook**, so Windows Apps no longer shows two entries with the same name.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.10

The installers stop asking things they should not.

- **No install note.** No installer asks any more whether it may send an anonymous note that the install worked, and none sends one. The next time a server set up earlier is updated, it loses the job that sent a second note with the first morning brief.
- **No browser question when you update on Windows.** Updating never shows the **Your browser** page or the page that asks for a connection code, and a computer keeps its browser connection as it is. A new install does not ask either.
- **A true word about email.** At the end, the installer on Windows, a Mac or a Linux computer names the mailbox your mission control is connected to, or says that email is optional and how to connect it, or says nothing when it cannot tell. Its notes, the deadlines README it writes and the mail tool's messages no longer name a book chapter; where a pointer helps, they give the page of the guide.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.9

Three faults readers ran into are fixed.

- **Folders in your notes.** Making, renaming and moving a folder in **Notes** works, and the folder is still there after you reload the page, with its notes. Until now it ended in an error.
- **Skills you save in the chat.** When you ask your assistant to save something as a skill, it lands in your mission control's `skills` folder, so it reaches your GitHub copy, your other computers and **Godspeed's brain**. Until now it went into the assistant's own folder, where none of them saw it. Updating moves the skills you saved there before into your `skills` folder, after keeping a copy of them in your backups.
- **"Open my notebook" on Windows.** The Start menu entry starts the notebook when it is not running yet and opens it when it is ready, instead of showing "This site can't be reached". Typing "Open my notebook" into Start search now finds it. When it cannot open the notebook, it says why in plain words.

Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.8

The chat answers faster. In Telegram the answer appears while it is written, in one message that grows, and no "let me check" lines are left behind.

### Voice replies

Talk to your assistant while you walk or drive, and listen to the answer. When you send it a voice note in Telegram, it answers with a voice note and the same answer as text, so you can listen now and read or search it later. Ask in writing for a spoken answer ("answer me with a voice note"), and you get one too, with the text.

- It is on by default in your Telegram chat. Send `/voice off` there to get text only, `/voice tts` to have every answer spoken, and `/voice on` to go back. It does not make the Hermes app on your computer read every answer aloud.
- The voice is a free Microsoft voice that speaks the language of the answer. Or use your own ElevenLabs voice: in Settings, Voice replies, enter your ElevenLabs key, the voice, the model and its voice settings (stability, similarity, style, as on the ElevenLabs voice page). Godspeed makes a short sample first, plays it to you, and keeps the voice only if the sample worked. The key stays on your device, with your other keys.
- The written answer always arrives. When the voice service refuses, for example because your ElevenLabs credits are used up, you get the text and Godspeed tells you once why the voice note is missing.

Updating keeps your folder, notes and settings. A chat where you already chose `/voice off` keeps it.

## New in 2.0.0-beta.7

What you install changes only when a version is released. Until now the install lines took whatever had been merged that day, so a change made in the morning was on a stranger's computer in the afternoon, tried or not. They now read the current public version, and it moves only when the maintainer releases one. Nothing inside Godspeed changes, and updating keeps your folder, notes and settings.

A released version can also be taken back. If something is wrong with it, the installers refuse it from then on and install the version before it instead, so a line or a link you saved cannot put it on your computer either.

## New in 2.0.0-beta.5 (24 October 2026)

Search by meaning keeps the notebook responsive. Links in a note open when clicked, and text you type stays in the editor if saving fails. The Review page checks for repeats before adding a suggestion.

Add-ons can ask the AI you connected with `godspeed-model`, use your backup when needed, write searchable notes without queuing processing, and keep deadlines. [The add-on interface](docs/full-version/addon-model.md) describes those commands.

### A backup AI

Your mission control thinks with one AI, the one you connected at setup. When that AI fails, for example during an outage, when its usage limit is reached or when its sign-in runs out, the routines that need it stop until you fix it.

Now you can connect a second AI yourself as a backup, for example Claude when your main AI is ChatGPT, or the other way round. Godspeed uses it only when the main AI fails, and only for that one request; the next request tries the main AI first again. It never adds a backup by itself, so your work never moves to another paid service unless you chose it.

- You connect the backup the same ways as your main AI, in the same places, and it is tested before it is kept.
- On a computer, and in the notebook on a server: Settings, Your AI, Backup AI. Sign in with your ChatGPT plan right there, or use a key of OpenRouter, OpenAI or another service. Your main AI can now be signed in with a ChatGPT plan in Settings too, as it already could in Telegram.
- On the one-line server, in Telegram: send `/backupai`. It offers the same AIs as the first setup. A short setup takes over the chat for a few minutes. It needs no AI, so it works even while your main AI is down, and it deletes your key from the chat as soon as it has read it.
- A backup is another service than your main AI: when one service fails, its other models usually fail with it.
- Settings shows your backup, how often it answered while your main AI was failing, and a button to remove it. Its check now asks the main AI and the backup each on their own, so a working backup no longer hides a main AI that is broken.
- Add-ons that ask Godspeed for an answer get the backup too, and the answer says when the backup gave it.
- When your main AI has been failing for more than an hour while the backup does the work, Godspeed tells you once.

Updating keeps your folder, notes and settings. Nothing changes until you connect a backup.

### add-ons that write many notes

Some add-ons write a note for each thing they handle, for example one note per scanned letter, with its summary and key facts already in it. Until now your notebook's AI read every one of those notes again, at most 40 a day and oldest first, so a pile of a few hundred letters held your own notes back for weeks.

- An add-on can now mark its notes so that your notebook's AI does not read them again. You still find them in search, and your assistant still finds them when you ask about a letter. Your own notes are read as before.
- When you move a note to the trash, or take out the sentence a suggestion came from, the suggestions from that note you had not kept yet leave the Review Queue. Restore the note and they are back. What you kept stays.
- **Classify unclassified vault notes** no longer counts the notes it does not classify.

For add-on authors: `docs/full-version/addon-model.md`, "Notes an add-on writes".

### deadlines from add-ons

An add-on can now give Godspeed a deadline it found, for example a documents add-on that reads "pay by 20 November" in a scanned letter. It is a normal deadline: it is in your deadline list, your deadline reminders and your morning brief mention it as the day comes, and you close or move it the way you close or move any deadline. The add-on sends no reminders of its own, so nothing reminds you twice.

- Once you change such a deadline's day or name, or close or drop it, it is yours: the add-on can never change it again.
- An add-on makes each deadline once, also when it reads the same letter again.

For add-on authors: `docs/full-version/addon-model.md`, "Deadlines an add-on keeps".

### a Review page without repeats

When your notebook reads a new note, its AI suggests facts, timeline entries and people for your Review page. Until now everything it answered went there, also what your notebook already knew, and the same things again each time the note was saved: a phone number you had saved long ago, the same trip three times, a hotel's booking number as a fact about you.

- Your notebook now checks every suggestion against what it already has, by one rule for "the same thing" that keeping a suggestion uses too. A fact is the same when it is about the same person, of the same kind and has the same value, also written another way: +44 7700 900123 and 07700 900 123, € 120,50 and 120.50 €, 15 June 2041 and 2041-06-15, an email in capitals. A timeline entry is the same on the same day from the same note, or with nearly the same title a day apart. A person is the same by name or nickname. Keep never adds a second copy of something you have.
- Nothing is suggested twice, whatever you did with it the first time: kept, removed or blocked.
- A note processed again after you edited it brings only what your new words say.
- A note was sometimes processed again with the same text, when it finished while another program was writing to your mission control folder. That no longer happens.
- The AI is asked to leave out details of documents, bookings and invoices, such as booking and invoice numbers or a hotel's phone number, and timeline entries for routine things, such as a letter arriving.
- Each card on the Review page says what it is: Timeline entry, Fact about you, Fact about a person by name, or New person. Facts no longer have a calendar icon, and pointing at the icon says what Keep does.
- Your assistant can now remove, roll back, block or snooze waiting suggestions when you ask it to. Keeping one still needs your own words.

What was left out is listed in `.godspeed/suggestion-filter.jsonl` in your mission control folder. Updating keeps your folder, notes and settings, and suggestions already waiting stay where they are.

### tracker changes from Claude Code

Asked in Claude Code to change a tracker, a habit or a meal you already have, for example "the health talk should also look at my workouts tracker", your notebook refused with "Read the current record hash before editing", although Claude Code had just read the tracker. Claude Code sent the version it had read as text, because the notebook never said that it takes a list of versions there.

- The notebook now tells every AI app you connect what each part of such a request looks like, so a list of versions arrives as a list. It also reads the text Claude Code sent until now.
- A change to something that changed after the AI read it is still refused, as before.
- The same works for goals, routines and deadlines: an AI app can name the version of what it changes in the same way as for a tracker.

### web addresses for add-ons

Some add-ons need a web address on your server, for example a documents add-on whose archive you open on your phone. Until now such an add-on changed the file that gives your notebook its address, and on a server where Godspeed brings its own Caddy every update took that change out again, so the add-on's address was gone until the add-on noticed, up to an hour later.

- Your server now has a folder for add-ons' web addresses, `/etc/caddy/godspeed-addons/`. Each add-on puts a file of its own there, and Godspeed never writes in it, so an update keeps every add-on's address.
- An add-on can also add a path to your notebook's own address, such as `https://<your server>/pictures/`, and show it only to whoever is signed in to your notebook.

Your server gets the folder when you update it. For add-on authors: `docs/full-version/addon-model.md`, "A web address for an add-on".

### Godspeed inside another project's folder

Checked out inside the folder of a JavaScript project whose settings say its files are ES modules, for example an add-on's own repository, Godspeed's tools took that setting for their own: the deadline tool stopped with "require is not defined", and the notebook, which uses it, did not start. Godspeed now carries its own setting, so its tools and the notebook work wherever it is checked out, and the helper that lends your computer's browser works wherever it is installed.

## New in 2.0.0-beta.4 (21 October 2026): a small copy before each update

Before every update the installer saves a copy of your notebook, so you can go back if the update goes wrong. Until now that copy took your whole folder, also your work folder with its recordings and downloads. On a grown mission control it was gigabytes and many minutes, and an update refused to start when the disk had no room for it. Old copies also piled up.

Now the copy holds only what an update can change, never your work folder. When your folder is a Git repository, it holds only what Git does not already keep, and Git keeps the rest. On one computer it took 85 MB and a few seconds instead of 8.33 GB and sixteen minutes. Once an update has worked, its copy stays as your way back and every older one is removed, also the full copies earlier versions left behind. Importing from Menerio makes the same small copy first, and only the newest import's copy stays.

The update itself is faster too: it reads your notebook once instead of five times. On Windows it waits for a slow first start instead of calling it failed; on one computer the notebook needed two minutes after an update, and the setup used to give up after one. Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.3 (20 October 2026)

Clearing a conversation now starts a fresh AI conversation. Late replies cannot restore the cleared chat. Your saved notes stay in place. Updating keeps your folder, notes and settings.

## New in 2.0.0-beta.2 (20 October 2026)

Pausing the journal now stops new journal entries from chat and stops its check-ins. Resuming starts it again. Your saved entries stay in place. Updating keeps your folder, notes and settings.

## The first beta (19 October 2026)

This is the first beta of version 2, 2.0.0-beta.1: the version for the first people who install and use it on their own. It brings everything below. Updating keeps your folder, your notes and your settings.

Your goals:

- Your goals have their own page in the notebook, under Goals in the sidebar. It shows the weekly number and its readings over time, what each step should do to it and what it did, today's decision, the steps and whether their checks passed, what went out, what the research found, and when the next check is. You can tell it this week's number there.
- A number you tell the notebook or the chat for a goal now counts as a reading of its weekly number, so the weekly check can say whether the steps helped. Until now it was kept where the check never looked.
- Steps you allowed once go out even when you have no morning brief, and the daily round tells you what went out. Until now they went out only after a morning brief had shown them, and a first goal starts without one.
- Coaching talks are prepared the night before. A new routine, "Coaching talk preparation", runs at 03:00 on your clock and prepares each talk of the next day, such as your weekly check-in: it reads your goal and its research, what changed and what you said, and writes the talk's opening and the notes the talk carries. It writes only that preparation and contacts nobody. A talk it could not prepare opens as before. So a first goal now starts seven routines: the nightly goal research, the daily round's two (one picks the day's work, one does it), deadline reminders, the weekly check-in, the coach's reminders, and this one. A mission control that already has its routines gets it once, after the update, unless you removed routines on purpose.
- The nightly goal research keeps what it found when your AI writes it in a layout of its own. A smaller model wrote 29 people, 5 cases and 10 claims as one line each, and the night counted none of them and called itself unfinished. Now they are put in the research files' own form and count.
- A step of your daily round can no longer be filed with a check that can never pass, such as `test -ge 900` (a comparison with nothing on one side). Such a step stayed unfinished for good, and nothing said why. Now the check is refused when it is filed, with an example of one that works.
- A deadline you save in Settings or tell the notebook's chat is now a real deadline: the reminders and the morning brief see it. Deadlines saved the old way are moved over once.

Settings:

- Connecting your AI in Settings now also connects your routines, and Settings says whether they can reach it. Until now Settings connected only the notebook's chat, and the routines failed every morning for someone who did what the installer said.
- Connecting your AI in Settings, and every request after it, tries again when the AI company's service has a passing fault (an error 502, 503, 504 or 429), instead of failing at once.
- Settings has an About section: your version and release code, where your folder, notes, files and backups are, the food table's source and licence, and links to the user guide.
- The Notifications switches turn the morning brief and the weekly review on and off for real, at the time you choose. Recovery says how the last nightly backup went.
- Routine times moves your routines to the time you choose, Enable routine offers your mission control's own recipes by name, and results go to Telegram whenever this computer's assistant has a Telegram bot. The journal's check-ins, evening list and weekly summary run at the times you set.
- Connect AI in the sidebar opens Settings at the AI connection.

The notebook:

- A note shows its comments under it. You can add and delete them.
- A computer makes nightly backups from the start, also before your first goal, and a backup that failed is said in plain words.
- An export imports again, also into a notebook that is already set up. Keys for other apps are left out of every export.
- The morning brief carries what your watches found.
- A new mission control starts with its first commit, so searching your folder finds its files from day one, and the nightly research is saved in the folder's history on a computer that never used Git.

Installing and removing:

- The Linux and Mac installer counts the notebook as running only when the notebook that answers is its own. Under WSL on Windows every Linux distro shares one network, so another distro's notebook could answer in its place; now the installer says so, and how to choose another port.
- On a Mac the notebook starts when you log in and runs in the background. Until now it ran only while its Terminal window stayed open. A Mac without Homebrew is told how to get it before anything is downloaded.
- `mc-uninstall` removes the program from a Mac or Linux computer in one command and leaves your mission control folder.
- Gmail can be connected on a Mac, on an ARM Linux computer and on the one-line server.
- The anonymous install count you can say yes to goes to godspeedmissioncontrol.com, and its question no longer names a person.
- One version name everywhere: 2.0.0-beta.1.

Skills and add-ons:

- When you ask your assistant to book, buy or cancel something, your request is the yes it needs. A starter rule said "never book anything without asking first", and a small model refused a booking it had just been asked for. A step you did not ask for still waits for your yes. A new mission control gets the new wording.
- The deadline skill reads as plain English again: some of its questions had garbled words, and it named a program you do not have.
- "Track journal" and "track Tagebuch" start a journal entry, as the tracker skill already said. The journal skill still said that no message starting with "track" was a journal entry, so a dictated "Track journal. Done with the weekly plan." could be refused.
- Asking your assistant to caption a video works again.
- Phone calls work on a Linux computer set up with the Linux installer.
- /radar and /subs answer in Telegram.

## New on 18 October 2026

- On a Mac or Linux computer, the one-line installer no longer stops at "Installing Hermes..." when you run it in a terminal. Hermes' own installer was waiting there, out of sight, for answers to its setup questions. Now it does not ask them.
- On a Mac or Linux computer your assistant can now use your notebook, for example to save a note or find a person. A new installation left it without the notebook's tools, so it answered that your notebook was not connected. Updating to this release gives them to an installation that lacks them.

## New on 17 October 2026

- Your first goal now starts its routines every time: the daily round, deadline reminders, the weekly check-in, the coach's reminders and the nightly goal research. Until now it started none of them when something else was planned first. On a new server that was the one-time message that invites you to the getting-to-know-you chat. On a computer it was a morning brief, a research watch or a reminder you asked for before your first goal, or the city you named in the getting-to-know-you chat. Now only routines that were on the computer before your mission control came, or that work for another folder, keep them away.
- If your mission control missed its routines this way, this update brings them. They start once the updated notebook runs. A routine you removed yourself stays removed.
- Notes save reliably again. After a few quick saves a note could refuse every later save with "This record changed". Now the next save goes through, and what you typed is never lost. A note's text also saves when the notebook added tags or a summary to it while you typed.
- Timeline moments have a clearer impact scale: Everyday, Short-term, Lasting and Life-defining, each with a short description. Your assistant uses the same scale. Everyday moments belong on your timeline too.
- The notebook's Documentation link opens the user guide. It used to show "This page is unavailable".
- The one-line server installer no longer stops on a brand-new server with "Could not get lock". It waits while the server installs its own updates, then installs Docker.
- Smaller fixes: a one-time sign-in link signs you in again, and a day whose work was chosen is no longer reported as unfinished.

## New on 16 October 2026, second update

- Setting up a server now comes in two parts. The first is technical and takes about five minutes: in Telegram you connect an AI, such as ChatGPT or Claude, and say whether this is your first Godspeed Mission Control. Your clock is set from your computer's time zone. GitHub comes up only if you want to bring in a Mission Control you already keep there.
- Getting to know you comes afterwards, whenever you like. About ten minutes after the setup your mission control writes to you once, with no reminders after it. Reply when you are ready, or send the word `context` at any time, in Telegram or in the notebook's chat. It asks where you live (only for the time zone, and only when your computer did not tell it), a little about you, and what you want help with first, one question at a time. Every question can be skipped. If you have never written down who you are, it shows you three easy ways: send the file from the book, let ChatGPT or Claude write it for you with a message it gives you to copy, or answer five short questions. What you tell it is shown on the page Godspeed's brain, with Undo.
- The dashboard has a big "Chat with Godspeed" button at the top, and a "Tell Godspeed about you" card until that chat is done or you hide it.
- Connecting Telegram on the setup page: a bot you have used before shows no Start button, so the page also shows the message to send it, with a Copy button.
- Asked how to open your notebook, your mission control says to sign in with the username and password you chose at setup, and what to do if you forgot them.
- Also new since 15 October: the Identity page is now "Godspeed's brain", with numbered rules that save as shown, extra instructions and its own chat beside it; coaching talks can open from a talk prepared ahead from your goal's research (the routine that prepares them every night came with the release of 18 October) and answer in two sentences at most; and an update keeps the newest three copies it made of your notebook, so old copies no longer fill the disk.

## New earlier on 16 October 2026

The installers' last words say what comes next. The Windows setup's last page, and the last lines of the Linux and Mac installer and of the one-line server installer, now say where your mission control is, how to start talking to it, and where I write about it. On Windows that page used to keep the stock "Setup has finished" text. This release otherwise keeps the notebook of 15 October.

## New on 15 October 2026

- The notebook has an Identity page, under System: who your assistant is, what it may and may not do (your rules, and the instructions for connected AI apps that My Profile held), what it knows about you, and how it does its jobs (your recipes). You see and change them there. Every part keeps its earlier versions, with "Undo last change" and "Restore this version", and your assistant can make the same changes when you ask it in the chat.
- Hermes, the program behind your assistant, now takes its identity from "who it is". Until now it told itself "You are Hermes Agent" before it read your manual. Its identity file (`SOUL.md` in the assistant's own folder) is written from the "who it is" paragraph of your `AGENTS.md`. On an installation you update, this happens during the update and each time the notebook starts, and the text it replaces is kept beside it. A `SOUL.md` you wrote yourself is left as it is; the Identity page names it and offers to replace it.
- If a program of your own keeps the list of rules in your `AGENTS.md`, the Identity page changes a rule only when it would write that list exactly as your program does. Otherwise it leaves your rules to that program.
- Habits are forgiving. Every day you did a habit stays in its lifetime total, even after a break. Two missed days a month are covered automatically, holidays and illness can be excused afterwards, and each habit shows a calendar of its last seven days. On Telegram, a habit reminder has buttons to mark it done.
- More than one coaching talk may look at the same tracker or habit. Asking for another talk while one is open starts that talk, and a talk you started in the chat is not brought up again as waiting.
- The daily round gives every dated chance from a goal's research that closes within two weeks a step, unless you dropped the idea. A step only you can take that is still waiting counts toward your one step a day.
- The installed app's icon is the G on a transparent background.
- The server image collects the programs it has finished with by itself. Before, a server whose setup did not ask for that kept one finished program from every sync.
- A notebook that brought in Menerio before 8 October syncs again. The retired Lexicon's pages stopped it; they now stay in `notebook/Lexicon/` as ordinary pages.

## New on 14 October 2026

The notebook no longer calls every installation a test installation. Its unavailable-page message also uses ordinary wording. This release otherwise keeps the notebook from 13 October. The installer keeps its starter files matched to that notebook version.

## New on 13 October 2026

- Every goal now has research of its own, kept current every night. A new routine runs at 00:15 on your clock and looks for who leads the field, who reached the goal from a start like yours, what was just proven wrong, and chances with a closing date. It writes what it finds into the goal's research folder, `goals/research/<goal>/`, and checks every quote it keeps against the page it came from. Its instructions are to read pages and write files only, and never to contact anyone or spend anything; Hermes, which runs your routines, takes no list of tools, so those instructions are what holds it. A mission control that already has its routines gets this one too, once, unless you removed routines on purpose.
- A research night that was cut off part way is never counted as done. Its goal goes first the next night, and a goal that had no time left says so in its own research folder.
- The daily round reads each goal's research before it picks the day's work. Every step it plans copies a person or a case from that research, names what holds the goal back right now, and says how the step changes that. At most one step a day is yours to do.
- You can allow one kind of step for a goal once, in your own words, with a number per week (`mc-goals allow`). Such a step then goes out at its set time unless you say stop: your morning brief lists it that morning, and `mc-work stop` keeps it back. A step that reaches nobody else can also be allowed to go ahead by itself, and the next morning brief says what it did. Money, sign-ups, bookings, cancellations, a first message to someone new and anything on LinkedIn by automation always ask you first.
- A new installation no longer starts with a review of the next-action recipe, a recipe it never changed. Until that review was settled, the notebook did not sync.

## New on 12 October 2026, second update

- Trackers you talk to. Say "track belly 92 cm" and your mission control asks once whether to start a tracker called Belly, then keeps the number; after that, "track belly 91" is enough. Your trackers are in Collections, under Trackers. One you have not used for 30 days rests there, with everything kept, until your next "track".
- A cycle tracker for the period: "track period", "track period over", or a symptom such as "track cramps". After two complete cycles it says when the next period is likely to start, and if you ask, it gives a heads-up in your morning brief. It is not for contraception, for trying to conceive or for a diagnosis, and it says so.
- A food tracker: "track breakfast, two eggs and a slice of rye bread" works out calories and protein from the German food table BLS 4.0 of the Max Rubner-Institut, which your mission control downloads once and then uses offline (Settings, About names it and its licence). Packaged food can be looked up by barcode or brand on Open Food Facts. A daily target is optional.
- Headaches and habits answer to "track" too. A coaching talk can be told what it may look at and what it must never do: "The health talk may also look at my sleep tracker", "The health talk must never suggest buying anything".
- A habit day you mark "skip" no longer counts against the habit.

## New earlier on 12 October 2026

- Every new conversation is saved. What you type to the AI apps on your computer (Hermes, your mission control's own assistant, Claude Code, Codex and OpenCode) and what they answer goes into the conversation archive in `prompts/archive/`, from the day you install or update. The one-click server saves its Telegram chat every hour.
- The "Your conversations" boxes and `--sources` decide one thing only: whether chats from before the install are brought in as well. Unticked, only new chats are saved.
- When your assistant cannot recall an earlier conversation, it runs `mc-prompt-archive search` before saying it does not know. That search now works on Windows without a Python of your own, from cmd and PowerShell, and from any folder.
- Trackers: say "track" and a number or a thing, and your mission control keeps the count.

## New on 10 October 2026

- Programming goes to a coding helper. When you ask your mission control to write or change code in one of your projects, it hands the work to a helper that works only in that project's folder, tests and saves it there, and reports back, so your conversation keeps its context. Claude Code does this by itself; the manual tells Codex and Hermes to do the same.
- On Linux, a routine that ran in the same instant the notebook first looked at it is no longer overlooked.

## New on 9 October 2026, for the book's second edition

- Your first goal starts five routines by itself: the daily round's two (one picks the day's work, one does it), deadline reminders, and a weekly check-in about the goal on Sundays with the coach's reminders. Later releases added the nightly goal research and the preparation of coaching talks, so a first goal started seven by beta.16. The daily connection check of beta.17 makes it eight. The nightly cleanup is separate: every installation schedules it before any goal.
- The notebook keeps the people, facts and events you tell it about, one page per person. Each kind of fact has one fixed name, and a newer value ends the older one.
- The note graph is back, worked out from your notes when you open it.
- A computer can connect its own GitHub copy from Settings, and mail works on a computer too.
- A second computer or a server joins the mission control you already have, and the server runs the routines.
- A weekly review and a research watch come with every new mission control.
- On Windows, the mission control's own commands work inside the assistant's chat.
- The assistant asks its questions in the chat and waits for your answer, keeps what you tell it in the notebook instead of a memory of its own, and reads the notebook directly, so the morning brief knows you. The daily round tells you what it decided, or that it could not finish.
- Smaller fixes: deadlines are always read from the mission control you are working in, a deadline file that cannot be read is shown as needing a look, Settings shows when the weekly check-in really runs, and the chat no longer shows the assistant's waiting lines.

## Windows

[Download GodspeedSetup.exe](https://github.com/MichaelZelbel/godspeed-mission-control/releases/latest/download/GodspeedSetup.exe), then run it.

That is the release marked Latest, the current public version. It changes only when a version is released, and a version that was taken back is not it any more.

This uses Godspeed's original setup wizard and shared installer, then connects the integrated notebook. On a PC that already has Godspeed, the wizard selects a separate installation by default. The notebook opens at [http://127.0.0.1:47831/dashboard](http://127.0.0.1:47831/dashboard). Connect your own model account in Settings to use the assistant. The installer is unsigned.

The executable is also [committed in this repository](installers/GodspeedSetup.exe). The [download page](https://github.com/MichaelZelbel/godspeed-mission-control/releases/latest) lists the same file and its checksums.

## Linux or Mac

This uses Godspeed's shared native installer for Git, Node.js, Hermes and the Godspeed folders, then adds the notebook. Docker is not required for this route. On a Mac, the notebook starting by itself, `mc-uninstall` and connecting Gmail were checked on GitHub's Mac test computers; the whole one-line install on a real Mac has not been checked yet.

Paste this line into a Terminal window:

```bash
curl -fsSL https://godspeedmissioncontrol.com/install | bash
```

It installs the current public version. That version changes only when the maintainer releases one, so pasting the line again next month gives you what was released, not whatever was changed yesterday. A version that was taken back is refused in one plain sentence, and nothing on the computer is changed.

If you would rather have the file in front of you first, this is the same installer from the same version:

```bash
curl -fsSLO https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/install-godspeed.sh
bash install-godspeed.sh
```

To install another stage than the public one, name it with `GODSPEED_STAGE_REF`, for example a release candidate before it is released to everybody:

```bash
curl -fsSLO https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/candidate/2.0.0-beta.7/install-godspeed.sh
GODSPEED_STAGE_REF=candidate/2.0.0-beta.7 bash install-godspeed.sh
```

Take the installer from the stage you are installing, as above: each stage's installer and the version it installs belong together.

On a computer that already has Godspeed, use the original installer's separate-folder option:

```bash
bash install-godspeed.sh --beside --godspeed "$HOME/godspeed-v2"
```

The notebook opens locally at `http://127.0.0.1:47831/dashboard`. On Linux it starts through systemd. Use the Hostinger installation below for a deployment with HTTPS.

The default folder is `~/godspeed-v2`. The original installer also accepts `--godspeed` and `--repo`.

`install-godspeed.sh` at the top of each stage is that stage's installer, and the short line above fetches it from the public stage, so both lines install the same version. It names no version itself: it reads the version it installs from `stage.json` beside it, the one file that says what a published version is made of (`stage/README.md`). For development only: `install-godspeed-dev.sh` installs the development branch's newest commit, so it can differ from one day to the next. It is not for readers.

On a server, the installer also gives the notebook a web address with HTTPS. A server is a Linux computer without a desktop whose public address has a name in public DNS; another name can be given with `GODSPEED_HOST=notebook.example.com`. The address is `https://` plus that name, or that name with `:48443` when the server's own Caddy already serves it. At the end the installer prints a private link that makes your account (username, password, and a recovery code to keep); after that you sign in there. Ports 80 and 443 must be free or held by Caddy, and the installer needs sudo once. The assistant and the routines on the server keep using `http://127.0.0.1:47831`, which asks no sign-in and answers only on the server itself.

## One-click Hostinger installation

[Install Godspeed Mission Control v2 on Hostinger](https://godspeedmissioncontrol.com/hostinger). This prepares a private deployment configuration for Hostinger's Deploy button, then gives you your new server's setup link. Hostinger charges for the server; complete its checkout yourself. The image it installs is pinned to one exact build.

## Problems and ideas

- **Something does not work?** Look at [Known issues](https://godspeedmissioncontrol.com/guide/known-issues) first. It may be there already, with what to do about it.
- **Something broken that is not listed there?** [Report it here](https://github.com/MichaelZelbel/godspeed-mission-control/issues/new/choose). A short form asks what happened and where to find the log. You need a free GitHub account.
- **An idea for a new feature?** Share it in [Ideas](https://github.com/MichaelZelbel/godspeed-mission-control/discussions/categories/ideas), where others can vote for it.
- **A question about using it?** Ask in [Q&A](https://github.com/MichaelZelbel/godspeed-mission-control/discussions/categories/q-a).
- **A security problem, or no GitHub account?** Write to [support@ownward.studio](mailto:support@ownward.studio). A problem someone could misuse never goes into a public report.

## Status

Version 2 is in its first beta. Windows and Linux core flows have been checked. On a Mac, the notebook starting by itself, `mc-uninstall` and connecting Gmail were checked on GitHub's Mac test computers, but not a whole install on a real Mac. Actual two-week user outcomes remain unverified. Some historical memory reviews lack enough information for Undo and report that limitation. The wider release and recipe checks remain incomplete. See [the trial handoff](docs/full-version/trial-handoff.md) for the remaining limits.

Godspeed's code is MIT licensed. Included Menerio-derived notebook components retain their stated AGPL license. Source and notices are included in the packages.
