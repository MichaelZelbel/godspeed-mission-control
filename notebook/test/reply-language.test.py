"""godspeed-reply (notebook/assistant-files/godspeed-reply): the reply goes out in the language of the
message it answers. The plugin's own code runs for real, against a real SQLite store shaped like
Hermes' (sessions, messages) and a stand-in for the `godspeed-model` command the notebook installs,
which answers from a table and records every request. A text it has no answer for, or every request
while a file "fail-next" is there (which it then counts down), fails as godspeed-model does: exit 1
and its error words (the file "error.txt") on stderr. A second, stricter try (the system words "Never
repeat the original text") is answered from the table's "strict:<text>" when there is one. Run: python reply-language.test.py [-v]"""
import importlib.util
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import types
import unittest

SOURCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assistant-files", "godspeed-reply")

STAND_IN = """#!%s
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
request = json.load(sys.stdin)
with open(os.path.join(here, "requests.jsonl"), "a", encoding="utf-8") as f:
    f.write(json.dumps(request) + "\\n")
table = json.load(open(os.path.join(here, "table.json"), encoding="utf-8"))
text = request["prompt"].split("\\n\\n", 1)[1]
if "Never repeat the original text" in request["system"] and "strict:" + text in table:
    text = "strict:" + text
fail_next = os.path.join(here, "fail-next")
failing = os.path.exists(fail_next)
if failing:
    left = int(open(fail_next).read()) - 1
    if left > 0:
        open(fail_next, "w").write(str(left))
    else:
        os.remove(fail_next)
if failing or text not in table:
    if os.path.exists(os.path.join(here, "error.txt")):
        sys.stderr.write(open(os.path.join(here, "error.txt"), encoding="utf-8").read())
    sys.exit(1)
print(json.dumps({"text": table[text]}))
"""

JOURNAL = [
    "Track Journal: finished the login page and starting on the API docs",
    "Done with the API docs, now working on the tests for the login page",
    "I finished the tests and started on the release notes for this week",
]
DRAFT = "Alles klar, das ist gespeichert. Woran merkst du, dass es fertig ist?"
SENT = "Got it, that is saved. What does done look like?"
STATUS_REPLIES = [  # the review of PR #465, D1
    ("Gespeichert: Login-Seite fertig, API-Doku in Arbeit, Tests offen.",
     "Saved: login page done, API docs in progress, tests open."),
    ("Diese Woche ist noch offen:\n- Login-Seite: fertig\n- API-Doku: in Arbeit\n- Tests: offen",
     "Still open this week:\n- Login page: done\n- API docs: in progress\n- Tests: open"),
]
GERMAN_MESSAGE = "Ich bin heute mit dem Bericht fertig und fange jetzt mit den Tests an"


class Reply(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.mkdtemp(prefix="godspeed-reply-")
        self.home = os.path.join(self.temp, "home")
        self.plugin = os.path.join(self.home, "plugins", "godspeed-reply")
        shutil.copytree(SOURCE, self.plugin, ignore=shutil.ignore_patterns("__pycache__"))
        self.model = os.path.join(self.temp, "model")
        os.makedirs(self.model)
        command = os.path.join(self.model, "godspeed-model")
        with open(command, "w", encoding="utf-8") as f:
            f.write(STAND_IN % sys.executable)
        os.chmod(command, 0o755)
        if os.name == "nt":  # no shebangs here: the notebook installs a .cmd twin beside a shell file, so does the test
            with open(command + ".cmd", "w", encoding="utf-8") as f:
                f.write('@"%s" "%%~dp0godspeed-model" %%*\r\n' % sys.executable)
        with open(os.path.join(self.plugin, "model-command.txt"), "w", encoding="utf-8") as f:
            f.write(command + "\n")
        self.table = {}
        self.save_table()
        db = sqlite3.connect(os.path.join(self.home, "state.db"))
        db.executescript("CREATE TABLE sessions(id TEXT PRIMARY KEY, source TEXT NOT NULL);"
                         "CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,"
                         " role TEXT NOT NULL, content TEXT);")
        db.commit()
        self.db = db
        self.env = dict(os.environ)
        os.environ["HERMES_HOME"] = self.home
        os.environ.pop("GODSPEED_SCHEDULED_RUN", None)
        for name in ("godspeed_reply_steps_v1", "godspeed_progress_output_v1"):
            sys.modules.pop(name, None)
        spec = importlib.util.spec_from_file_location("godspeed_reply_under_test", os.path.join(self.plugin, "__init__.py"))
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)
        self.hooks = {}
        self.mod.register(types.SimpleNamespace(register_hook=lambda n, cb: self.hooks.setdefault(n, []).append(cb)))

    def tearDown(self):
        self.db.close()
        os.environ.clear()
        os.environ.update(self.env)
        shutil.rmtree(self.temp, ignore_errors=True)

    # -- helpers
    def save_table(self):
        with open(os.path.join(self.model, "table.json"), "w", encoding="utf-8") as f:
            json.dump(self.table, f)

    def teach(self, draft, translation):
        """The stand-in translates `draft` (as the plugin holds it back) into `translation`."""
        self.table[self.mod._protect(draft)[0]] = translation
        self.save_table()

    def fail_next(self, times, error=""):
        with open(os.path.join(self.model, "fail-next"), "w") as f:
            f.write(str(times))
        with open(os.path.join(self.model, "error.txt"), "w", encoding="utf-8") as f:
            f.write(error)

    def requests(self):
        try:
            with open(os.path.join(self.model, "requests.jsonl"), encoding="utf-8") as f:
                return [json.loads(line) for line in f if line.strip()]
        except OSError:
            return []

    def say(self, session, text, source="telegram"):
        self.db.execute("INSERT OR IGNORE INTO sessions(id, source) VALUES (?, ?)", (session, source))
        self.db.execute("INSERT INTO messages(session_id, role, content) VALUES (?, 'user', ?)", (session, text))
        self.db.commit()

    def send(self, session, draft, platform="telegram"):
        """What Hermes sends: the first replacement text of the hook, else the draft itself."""
        outs = [cb(response_text=draft, session_id=session, platform=platform, model="m", turn_id="t")
                for cb in self.hooks["transform_llm_output"]]
        return next((o for o in outs if isinstance(o, str) and o), draft)

    def log(self):
        with open(os.path.join(self.home, "logs", "godspeed-reply.log"), encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    # -- the cases of the ticket
    def test_three_english_journal_turns_with_a_german_draft_go_out_in_english(self):
        self.teach(DRAFT, SENT)
        for n, message in enumerate(JOURNAL):
            session = "journal-%d" % n
            self.say(session, message)
            self.assertEqual(self.send(session, DRAFT), SENT, message)
        self.assertEqual(len(self.requests()), 3)
        self.assertIn("English", self.requests()[0]["prompt"])
        self.assertEqual([e["result"] for e in self.log()], ["corrected"] * 3)

    def test_english_german_english_in_one_session_each_follow_their_message(self):
        english_draft = "I saved that. What does done look like for you?"
        german_sent = "Ich habe das gespeichert. Woran merkst du, dass es fertig ist?"
        self.teach(DRAFT, SENT)
        self.teach(english_draft, german_sent)
        self.say("chat", JOURNAL[0])
        self.assertEqual(self.send("chat", DRAFT), SENT)
        self.say("chat", GERMAN_MESSAGE)
        self.assertEqual(self.send("chat", english_draft), german_sent)
        self.say("chat", JOURNAL[1])
        self.teach(DRAFT + "!", SENT)
        self.assertEqual(self.send("chat", DRAFT + "!"), SENT)
        # A reply already in the message's language is left alone, with no request.
        before = len(self.requests())
        self.assertEqual(self.send("chat", SENT), SENT)
        self.assertEqual(len(self.requests()), before)

    def test_an_explicit_language_request_wins(self):
        listing = "Here is your list for today and the tasks that are open for this week"
        german = "Hier ist deine Liste für heute und die Aufgaben, die diese Woche offen sind"
        self.teach(listing, german)
        self.say("a", "Please answer in German from now on, what is on my list for today")
        self.assertEqual(self.send("a", listing), german)
        self.say("b", "Bitte antworte auf Englisch, was steht heute auf meiner Liste")
        self.teach(german, listing)
        self.assertEqual(self.send("b", german), listing)
        # The same English message without the request keeps its English reply, and a request
        # whose language the reply already has changes nothing.
        self.say("c", "What is on my list for today and for the rest of this week")
        self.assertEqual(self.send("c", listing), listing)
        self.say("d", "Translate this into English: the list for today and for this week")
        self.assertEqual(self.send("d", listing), listing)
        self.assertEqual(len(self.requests()), 2)

    def test_mixed_text_takes_the_language_of_the_messages_before_it(self):
        mixed = "Ok, das ist erledigt and I will save the notes for you now"
        self.assertIsNone(self.mod.language_of(mixed))
        self.say("m", JOURNAL[0])
        self.assertEqual(self.send("m", mixed), mixed)
        self.assertIsNone(self.mod.language_of("Das ist gut und I think the tests are done"))
        self.say("n", GERMAN_MESSAGE)
        self.say("n", "Das ist gut und I think the tests are done")
        self.assertEqual(self.send("n", DRAFT), DRAFT)
        self.assertEqual(self.requests(), [])

    def test_a_two_word_acknowledgement_goes_out_in_the_message_language(self):
        # Until #505 a two-word reply had no language and went out as it was; the review of PR #516
        # sent that back: a short answer in the wrong language is the case the issue is about.
        self.teach("Alles klar", "Got it")
        self.teach("Alles klar!", "Got it!")
        self.say("s", "Thanks, done")
        self.assertEqual(self.send("s", "Alles klar"), "Got it")
        self.say("t", JOURNAL[0])
        self.assertEqual(self.send("t", "Alles klar!"), "Got it!")
        self.assertEqual(len(self.requests()), 2)
        self.say("u", GERMAN_MESSAGE)
        self.say("u", "Ok")
        self.assertEqual(self.send("u", DRAFT), DRAFT)
        self.assertEqual(len(self.requests()), 2)

    # -- the review of PR #516: a short reply is judged against the message's language too
    def test_a_short_reply_in_the_other_language_is_translated(self):
        for session, message, draft, sent in (
                ("r-1", "Did my tests pass?", "Nein, zwei Tests sind fehlgeschlagen.", "No, two tests failed."),
                ("r-2", "Did my tests pass?", "Ja, sie sind durchgelaufen.", "Yes, they passed."),
                ("r-3", "Thanks", "Gern geschehen!", "You're welcome!"),
                ("r-4", "Thanks", "Gerne!", "You're welcome!"),
                ("r-5", "Danke", "You're welcome!", "Gern geschehen!"),
                ("r-6", "Danke", "No problem!", "Kein Problem!")):
            self.teach(draft, sent)
            self.say(session, message)
            self.assertEqual(self.send(session, draft), sent, (message, draft))
        self.assertEqual([(e["message_language"], e["draft_language"], e["result"]) for e in self.log()],
                         [("en", "de", "corrected")] * 4 + [("de", "en", "corrected")] * 2)

    def test_a_faithful_short_translation_without_listed_words_goes_out_without_the_notice(self):
        # The review of PR #516 (D1), owner decision on #531: "All right" and "Natürlich!" name no listed
        # word of their language; they were refused twice and the person got the could-not-translate notice.
        for session, message, draft, sent in (("f-1", "Thanks, done", "Alles klar", "All right"),
                                              ("f-2", "Danke", "Of course!", "Natürlich!")):
            self.teach(draft, sent)
            self.say(session, message)
            self.assertEqual(self.send(session, draft), sent, (message, draft))
        self.assertEqual(len(self.requests()), 2)
        self.assertEqual([(e["result"], e.get("failed_tries")) for e in self.log()], [("corrected", None)] * 2)
        self.assertEqual(self.mod.rejection("All right", "Alles klar", "en"), "")
        self.assertEqual(self.mod.rejection("Natürlich!", "Of course!", "de"), "")
        # A short answer is still refused when its words point to the source language, when it repeats
        # the draft, or when it has no words at all; a long draft keeps needing a word of the target.
        self.assertEqual(self.mod.rejection("Klar", "Alles klar", "en"), "not-clearly-English")
        self.assertEqual(self.mod.rejection("Of course!", "Of course!", "de"), "repeats-the-draft: unchanged")
        self.assertEqual(self.mod.rejection("👍", "Alles klar", "en"), "not-clearly-English")
        self.assertEqual(self.mod.rejection("All right", DRAFT, "en"), "not-clearly-English")

    def test_a_short_reply_already_in_the_message_language_is_unchanged(self):
        for session, message, draft in (("k-1", "Thanks", "You're welcome!"), ("k-2", "Danke", "Gern geschehen!"),
                                        ("k-3", "Did my tests pass?", "Yes, all 42 passed."),
                                        ("k-4", "Hast du das gespeichert?", "Ja, ist gespeichert."),
                                        ("k-5", "Call Jörg", "Done, Jörg is on the list.")):
            self.say(session, message)
            self.assertEqual(self.send(session, draft), draft, (message, draft))
        self.assertEqual(self.requests(), [])

    # -- #505: every message has a language, a short one too
    ENGLISH_DRAFT = "I saved that. What does done look like for you?"
    GERMAN_SENT = "Ich habe das gespeichert. Woran merkst du, dass es fertig ist?"

    def test_short_messages_have_a_language(self):
        self.teach(DRAFT, SENT)
        self.teach(self.ENGLISH_DRAFT, self.GERMAN_SENT)
        for session, message, draft, sent in (("short-1", "Did my tests pass?", DRAFT, SENT),
                                              ("short-2", "Kannst du den Eintrag speichern?", self.ENGLISH_DRAFT, self.GERMAN_SENT),
                                              ("short-3", "Danke", self.ENGLISH_DRAFT, self.GERMAN_SENT),
                                              ("short-4", "Thanks", DRAFT, SENT)):
            self.say(session, message)
            self.assertEqual(self.send(session, draft), sent, message)
        self.assertEqual([e["message_language"] for e in self.log()], ["en", "de", "de", "en"])

    def test_a_mixed_message_follows_the_person_then_their_setting(self):
        mixed = "Kannst du check the tests?"
        self.assertIsNone(self.mod.language_of(mixed, least=1))
        self.teach(DRAFT, SENT)
        self.teach(self.ENGLISH_DRAFT, self.GERMAN_SENT)
        # Nothing before it and no setting: English.
        self.say("mixed-1", mixed)
        self.assertEqual(self.send("mixed-1", DRAFT), SENT)
        # The language set in the person's add-on settings.
        root = os.path.join(self.temp, "mission-control")
        os.makedirs(os.path.join(root, "routines", "journal"))
        with open(os.path.join(root, "routines", "journal", "settings.json"), "w", encoding="utf-8") as f:
            json.dump({"language": "de"}, f)
        with open(os.path.join(self.plugin, "mission-control.txt"), "w", encoding="utf-8") as f:
            f.write(root + "\n")
        self.say("mixed-2", mixed)
        self.assertEqual(self.send("mixed-2", self.ENGLISH_DRAFT), self.GERMAN_SENT)
        # An earlier German message of the person wins over a setting of English.
        with open(os.path.join(root, "routines", "journal", "settings.json"), "w", encoding="utf-8") as f:
            json.dump({"language": "en"}, f)
        self.say("mixed-3", GERMAN_MESSAGE)
        self.say("mixed-3", mixed)
        self.assertEqual(self.send("mixed-3", DRAFT), DRAFT)

    def test_recent_messages_of_the_person_count_across_sessions(self):
        self.db.execute("ALTER TABLE sessions ADD COLUMN user_id TEXT")
        self.db.execute("INSERT INTO sessions(id, source, user_id) VALUES ('old', 'telegram', '7'), "
                        "('new', 'telegram', '7'), ('other', 'telegram', '8'), ('other-new', 'telegram', '8')")
        self.db.commit()
        self.teach(DRAFT, SENT)
        self.teach(self.ENGLISH_DRAFT, self.GERMAN_SENT)
        self.say("old", GERMAN_MESSAGE)
        self.say("other", JOURNAL[0])
        self.say("new", "Ok")
        self.assertEqual(self.send("new", self.ENGLISH_DRAFT), self.GERMAN_SENT)
        # Another person's messages do not count: person 8's own English one does.
        self.say("other-new", "Ok")
        self.assertEqual(self.send("other-new", DRAFT), SENT)

    def test_the_decision_itself(self):
        decide = self.mod._language.message_language
        self.assertEqual(decide("Danke"), "de")
        self.assertEqual(decide("Thanks!"), "en")
        self.assertEqual(decide("Danke, thanks", ["Ok", GERMAN_MESSAGE]), "de")
        self.assertEqual(decide("Ok", [], "de"), "de")
        self.assertEqual(decide("Ok"), "en")
        self.assertEqual(decide("Thanks", [GERMAN_MESSAGE], "de"), "en")
        self.assertEqual(decide("Bitte antworte auf Englisch", [GERMAN_MESSAGE]), "en")
        # A name with an umlaut is no German word: the person's English messages decide.
        for name in ("Call Jörg", "Email Müller", "Meet Günter tomorrow"):
            self.assertEqual(decide(name, [JOURNAL[0]] * 3), "en", name)
        self.assertEqual(decide("Call Jörg", [GERMAN_MESSAGE]), "de")

    # -- a third language is left alone
    SPANISH = "Hola, ¿es verdad que el pedido de mi madre ya llegó a la tienda?"
    SPANISH_DRAFT = "No lo sé, pero me parece que sí; a mí me llegó una nota de la tienda esta mañana."
    FRENCH = "Bonjour, as-tu reçu des nouvelles de la commande pour le magasin ?"
    FRENCH_DRAFT = "Je ne sais pas, mais il me semble que oui; je vais le vérifier pour vous."

    def test_a_spanish_or_french_message_keeps_its_answer_in_that_language(self):
        self.teach(self.SPANISH_DRAFT, "WRONG: translated")
        self.teach(self.FRENCH_DRAFT, "WRONG: translated")
        # Earlier English and German messages of the person must not pull the answer into their language.
        for session, message, draft in (("es", self.SPANISH, self.SPANISH_DRAFT), ("fr", self.FRENCH, self.FRENCH_DRAFT)):
            for earlier in (JOURNAL[0], GERMAN_MESSAGE):
                self.say(session, earlier)
            self.say(session, message)
            self.assertEqual(self.send(session, draft), draft, message)
        self.assertEqual(self.requests(), [])
        self.assertEqual([e["result"] for e in self.log()], ["other-language", "other-language"])

    def test_a_reply_in_a_third_language_is_not_a_language_of_ours(self):
        decide = self.mod._language
        self.assertTrue(decide.is_other_language(self.SPANISH_DRAFT))
        self.assertTrue(decide.is_other_language(self.FRENCH))
        self.assertIsNone(decide.reply_language(self.SPANISH_DRAFT))
        self.assertIsNone(decide.reply_language(self.FRENCH_DRAFT))
        # English and German, very short messages and names included, are as sure as before.
        for text in ("Danke", "Thanks", "Ok", "Did my tests pass?", "Call Jörg", "Check Alice's invoice for March",
                     "Meet Günter tomorrow", GERMAN_MESSAGE, JOURNAL[1], DRAFT, SENT, "Plan A, B or C, I'd say"):
            self.assertFalse(decide.is_other_language(text), text)
        self.assertEqual(decide.reply_language("Gern geschehen!"), "de")
        self.assertEqual(decide.reply_language("You're welcome!"), "en")

    def test_names_numbers_urls_and_quotes_survive_a_correction(self):
        draft = ('Ich habe "Projekt Nordlicht" mit Anna Schmidt auf 14 Aufgaben gesetzt, siehe '
                 'https://example.com/a?b=1 und `make test`. Das ist für den 3. Mai fertig.')
        held, kept = self.mod._protect(draft)
        self.assertEqual(len(kept), 3)
        marks = {k: "{{%d}}" % (i + 1) for i, k in enumerate(kept)}
        english = ("I put %s with Anna Schmidt on 14 tasks, see %s and %s. That is done for May 3."
                   % (marks['"Projekt Nordlicht"'], marks["https://example.com/a?b=1"], marks["`make test`"]))
        self.table[held] = english
        self.save_table()
        self.say("k", JOURNAL[0])
        sent = self.send("k", draft)
        for must in ('"Projekt Nordlicht"', "Anna Schmidt", "14", "https://example.com/a?b=1", "`make test`", "May 3"):
            self.assertIn(must, sent)
        self.assertNotIn("{{", sent)
        self.assertNotIn("Ich habe", sent)
        # What the model was shown held the protected parts back.
        self.assertNotIn("example.com", self.requests()[0]["prompt"])
        # A translation that drops a link, or changes a number, never goes out: the draft does, as written.
        for n, bad in enumerate((english.replace(marks["https://example.com/a?b=1"], "the link"),
                                 english.replace("14 tasks", "15 tasks"))):
            self.table[held] = bad
            self.save_table()
            self.say("bad%d" % n, JOURNAL[0])
            self.assertEqual(self.send("bad%d" % n, draft), self.mod.NOTICE["en"] + "\n\n" + draft)

    def test_a_sticker_tag_is_shielded_like_code_and_never_judged_as_a_word(self):
        # [[sticker:done]] is an instruction to the sticker plugin; "done" is an English word, so left
        # in a German draft it counted as a word of it, and in a German translation as a kept English
        # word (kept-a-word), which forced the stricter second try that drops or translates the tag.
        draft = "Alles klar, das ist gespeichert. Woran merkst du, dass es fertig ist?\n\n[[sticker:done]]"
        held, kept = self.mod._protect(draft)
        self.assertEqual(kept, ["[[sticker:done]]"])
        self.assertNotIn("sticker", held)
        self.assertEqual(self.mod._protect("Fertig [[ Sticker : thanks ]] [[sticker:ok]]")[1],
                         ["[[ Sticker : thanks ]]", "[[sticker:ok]]"])
        english = "Got it, that is saved. What does done look like?\n\n" + "{{1}}"
        self.table[held] = english
        self.save_table()
        self.say("s", JOURNAL[0])
        sent = self.send("s", draft)
        self.assertEqual(sent, "Got it, that is saved. What does done look like?\n\n[[sticker:done]]")
        self.assertEqual(len(self.requests()), 1, "the first translation was accepted")
        self.assertEqual(self.log()[-1]["result"], "corrected")

    def test_a_sticker_tag_is_not_counted_by_rejection(self):
        draft = "Alles klar, das ist erledigt und gespeichert.\n\n[[sticker:done]]"
        answer = "All right, that is finished and saved.\n\n[[sticker:done]]"
        self.assertEqual(self.mod.rejection(answer, draft, "en", kept_word=True), "")
        # The same words in a German answer: the tag's own word "done" does not make it "kept-a-word: English".
        german = "Alles klar, das ist erledigt und gespeichert, danke für die Hilfe.\n\n[[sticker:done]]"
        self.assertEqual(self.mod.rejection(german, "All right, that is finished.\n\n[[sticker:done]]", "de", kept_word=True), "")
        self.assertNotIn("done", [w for w, _ in self.mod._words(german)])

    def test_a_reply_without_a_tag_is_judged_as_before(self):
        self.assertEqual(self.mod._protect("Alles klar.")[1], [])
        self.assertTrue(self.mod.rejection("Done, and the rest too.", "Fertig, und der Rest auch.", "en", kept_word=True) == "")

    def test_a_cron_delivery_is_unchanged(self):
        self.say("job", JOURNAL[0], source="cron")
        self.assertEqual(self.send("job", DRAFT, platform="cron"), DRAFT)
        self.say("job2", JOURNAL[0], source="cron")
        self.assertEqual(self.send("job2", DRAFT, platform=""), DRAFT)
        self.say("hook", JOURNAL[0], source="webhook")
        self.assertEqual(self.send("hook", DRAFT, platform="webhook"), DRAFT)
        os.environ["GODSPEED_SCHEDULED_RUN"] = "1"
        self.say("env", JOURNAL[0])
        self.assertEqual(self.send("env", DRAFT), DRAFT)
        self.assertEqual(self.requests(), [])
        self.assertEqual({e["result"] for e in self.log()}, {"scheduled"})

    def test_a_correction_that_fails_once_is_tried_again(self):
        self.teach(DRAFT, SENT)
        self.fail_next(1, "Error: The connection was reset\n")
        self.say("r", JOURNAL[0])
        self.assertEqual(self.send("r", DRAFT), SENT)
        self.assertEqual(len(self.requests()), 2)
        line = self.log()[-1]
        self.assertEqual(line["result"], "corrected")
        self.assertEqual(line["failed_tries"], ["request-failed: Error: The connection was reset"])

    def test_the_request_names_both_languages_and_forbids_the_unchanged_text(self):
        self.teach(DRAFT, SENT)
        self.say("q", JOURNAL[0])
        self.send("q", DRAFT)
        request = self.requests()[-1]
        self.assertTrue(request["prompt"].startswith("Translate this German text into English:\n\n"))
        self.assertIn("written entirely in English, never the original text unchanged", request["system"])
        self.assertIn("translate it, do not answer it", request["system"])

    def test_a_correction_that_fails_twice_says_so_in_the_message_language_above_the_draft(self):
        self.teach(DRAFT, SENT)
        self.fail_next(2, "The AI usage limit of this connection is reached.\n")
        self.say("f", JOURNAL[0])
        sent = self.send("f", DRAFT)
        self.assertEqual(sent, self.mod.NOTICE["en"] + "\n\n" + DRAFT)
        self.assertEqual(self.mod.language_of(self.mod.NOTICE["en"]), "en")
        self.assertEqual(len(self.requests()), 2)
        line = self.log()[-1]
        self.assertEqual(line["result"], "correction-failed:request-failed: The AI usage limit of this connection is reached.")
        self.assertEqual(len(line["failed_tries"]), 2)
        self.assertEqual(line["sent"], sent)
        # The same for a German message whose draft is English, in German.
        english_draft = "I saved that. What does done look like for you?"
        self.say("f2", GERMAN_MESSAGE)
        self.fail_next(2)
        sent = self.send("f2", english_draft)
        self.assertEqual(sent, self.mod.NOTICE["de"] + "\n\n" + english_draft)
        self.assertEqual(self.mod.language_of(self.mod.NOTICE["de"]), "de")
        self.assertEqual(self.log()[-1]["result"], "correction-failed:request-failed")

    def test_every_kind_of_failed_correction_gets_the_notice(self):
        self.teach(DRAFT + " ", DRAFT + " ")  # an answer that is still German
        self.say("g", JOURNAL[1])
        self.assertEqual(self.send("g", DRAFT + " "), self.mod.NOTICE["en"] + "\n\n" + DRAFT + " ")
        self.assertEqual(self.log()[-1]["result"], "correction-failed:repeats-the-draft: unchanged")
        self.assertEqual(len(self.requests()), 2)
        # An answer in the draft's language, not the same text: the log names why, not the words.
        german_answer = "Gut, ich habe es gespeichert. Woran merkst du, dass es fertig ist?"
        self.teach(DRAFT + "   ", german_answer)
        self.say("g2", JOURNAL[1])
        self.assertEqual(self.send("g2", DRAFT + "   "), self.mod.NOTICE["en"] + "\n\n" + DRAFT + "   ")
        line = self.log()[-1]
        self.assertEqual(line["result"], "correction-failed:repeats-the-draft: part of it")
        self.assertNotIn("Gut, ich", json.dumps(line["failed_tries"], ensure_ascii=False))
        os.remove(os.path.join(self.plugin, "model-command.txt"))  # no door at all
        self.say("h", JOURNAL[2])
        self.assertEqual(self.send("h", DRAFT + "  "), self.mod.NOTICE["en"] + "\n\n" + DRAFT + "  ")
        self.assertEqual(self.log()[-1]["result"], "correction-failed:no-model-command")

    def test_the_log_keeps_the_error_words_without_keys_or_tokens(self):
        os.environ["GODSPEED_SCENARIO_AI_KEY"] = "plain-words-key-value"
        error = ("Error: 401 from https://ai.example/v1?key=abc123 with Authorization: \"Bearer qwertyuiop\" "
                 "(api_key=sk-live-0123456789abcdef, bot 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw, "
                 "id 9f8e7d6c5b4a39281706f5e4d3c2b1a0) for plain-words-key-value; the key: is invalid\n")
        self.fail_next(2, error)
        self.say("e", JOURNAL[0])
        self.send("e", DRAFT)
        logged = self.log()[-1]["result"]
        for secret in ("abc123", "qwertyuiop", "sk-live", "AAHdqTcv", "9f8e7d6c5b4a", "plain-words-key-value"):
            self.assertNotIn(secret, logged)
        for kept in ("Error: 401 from https://ai.example/v1", "the key: is invalid", "[redacted]"):
            self.assertIn(kept, logged)
        # Only the end of a long error is kept.
        self.fail_next(2, "x " * 1000 + "the last words\n")
        self.say("e2", JOURNAL[1])
        self.send("e2", DRAFT)
        logged = self.log()[-1]["result"]
        self.assertTrue(logged.endswith("the last words"))
        self.assertLessEqual(len(logged), len("correction-failed:request-failed: ") + self.mod.ERROR_CHARS)

    # -- the owner decision on #453 of 12 November: reject, retry once stricter, then the notice
    ECHO = (DRAFT + "\n\nWait, I need to correct that: the translation is below.\n\n"
            "Got it, that's saved. How do you notice that it's finished?")  # run 43115758752, chat-en-1
    def test_the_draft_wrapped_in_quotation_marks_above_its_translation_is_rejected(self):
        # run 45010372851, chat-en-1: quoted text is not judged, so the quoted copy hid the repeat (#970)
        translation = "Got it, that's saved. How do you know when it's finished?"
        for opening, closing in (('"', '"'), ("\u201e", "\u201c"), ("\u201c", "\u201d"), ("\u00ab", "\u00bb")):
            answer = "%s%s%s\n\nTranslation:\n\n%s" % (opening, DRAFT, closing, translation)
            self.assertEqual(self.mod.rejection(answer, DRAFT, "en"), "repeats-the-draft: part of it")
        english = "I saved that. What does done look like for you?"
        quoted = '"%s"\n\nÜbersetzung:\n\nIch habe das gespeichert. Woran erkennst du, dass es fertig ist?' % english
        self.assertEqual(self.mod.rejection(quoted, english, "de"), "repeats-the-draft: part of it")

    def test_a_quote_the_draft_held_is_not_counted_as_a_repeat(self):
        draft = 'Alles klar, ich habe "Projekt Nordlicht Phase zwei Start" gespeichert.'
        answer = 'Got it, I saved "Projekt Nordlicht Phase zwei Start" for you.'
        self.assertEqual(self.mod.rejection(answer, draft, "en"), "")

    MIXED = "Alles klar, I've saved the entry. How can you tell it's finished?"  # the same run, j1

    def test_the_draft_repeated_with_a_translation_is_rejected_and_the_stricter_try_goes_out(self):
        self.assertEqual(self.mod.rejection(self.ECHO, DRAFT, "en"), "repeats-the-draft: part of it")
        self.teach(DRAFT, self.ECHO)
        self.table["strict:" + DRAFT] = SENT
        self.save_table()
        self.say("echo", JOURNAL[0])
        self.assertEqual(self.send("echo", DRAFT), SENT)
        first, second = self.requests()
        self.assertNotIn("Never repeat the original text", first["system"])
        self.assertIn("Return only the message in English. Never repeat the original text or any part of it",
                      second["system"])
        line = self.log()[-1]
        self.assertEqual((line["result"], line["failed_tries"]), ("corrected", ["repeats-the-draft: part of it"]))
        self.assertNotIn("Wait, I need", json.dumps(line, ensure_ascii=False).replace(line["sent"], ""))

    def test_an_answer_that_mixes_the_languages_is_rejected(self):
        self.assertEqual(self.mod.rejection(self.MIXED, DRAFT, "en"), "mixed-languages: too many German words")
        self.assertEqual(self.mod.rejection("Got it, ich habe das saved. Und wie merkst du that it is done?", DRAFT, "en"),
                         "mixed-languages: too many German words")
        english_draft = "I saved that. What does done look like for you?"
        self.assertEqual(self.mod.rejection("Ich habe das gespeichert. What does fertig look like?", english_draft, "de"),
                         "mixed-languages: too many English words")
        self.teach(DRAFT, self.MIXED)
        self.say("mix", JOURNAL[0])
        self.assertEqual(self.send("mix", DRAFT), self.mod.NOTICE["en"] + "\n\n" + DRAFT)
        line = self.log()[-1]
        self.assertEqual(line["failed_tries"], ["mixed-languages: too many German words"] * 2)
        self.assertNotIn("I've saved", line["result"] + " ".join(line["failed_tries"]))

    def test_a_clean_answer_in_the_target_language_is_accepted(self):
        self.assertEqual(self.mod.rejection(SENT, DRAFT, "en"), "")
        self.assertEqual(self.mod.rejection("Got it, that's saved. How do you notice that it's finished?", DRAFT, "en"), "")
        # Names stay names, and an English word German writes as a noun is German.
        self.assertEqual(self.mod.rejection("I told Jürgen Müller in München that it is done.",
                                            "Ich habe Jürgen Müller in München gesagt, dass es fertig ist.", "en"), "")
        self.assertEqual(self.mod.rejection("Dein Meeting mit Anna ist verschoben, ich sage dir dann Bescheid.",
                                            "Your meeting with Anna is moved, I will let you know.", "de"), "")
        # A German status list answered in English keeps words like Login, API and Tests: they are not
        # judged one by one, so the faithful translation goes out (the review of PR #465, D1).
        for draft, answer in STATUS_REPLIES:
            self.assertEqual(self.mod.rejection(answer, draft, "en"), "", answer)
        self.assertEqual(self.mod.rejection("Got it, I saved the entry. How can you tell it's finished?",
                                            "Alles klar, ich habe den Eintrag gespeichert. Woran merkst du, dass es fertig ist?",
                                            "en"), "")
        # An answer with no word of either language is not clearly English.
        self.assertEqual(self.mod.rejection("👍", DRAFT, "en"), "not-clearly-English")
        self.teach(DRAFT, SENT)
        self.say("clean", JOURNAL[0])
        self.assertEqual(self.send("clean", DRAFT), SENT)
        self.assertEqual(len(self.requests()), 1)
        self.assertNotIn("failed_tries", self.log()[-1])

    def test_a_second_rejected_answer_sends_the_notice(self):
        self.teach(DRAFT, self.ECHO)
        self.table["strict:" + DRAFT] = self.MIXED
        self.save_table()
        self.say("twice", JOURNAL[0])
        self.assertEqual(self.send("twice", DRAFT), self.mod.NOTICE["en"] + "\n\n" + DRAFT)
        self.assertEqual(len(self.requests()), 2)
        line = self.log()[-1]
        self.assertEqual(line["result"], "correction-failed:mixed-languages: too many German words")
        self.assertEqual(line["failed_tries"], ["repeats-the-draft: part of it",
                                                "mixed-languages: too many German words"])

    # -- #486: a short reply may not keep a word of the other language, unless it is a loanword
    KEPT = "Got it, I saved the Eintrag. How can you tell that it is fertig?"  # the report on #486
    EINTRAG = "Alles klar, ich habe den Eintrag gespeichert. Woran merkst du, dass es fertig ist?"
    CLEAN = "Got it, I saved the entry. How can you tell that it is finished?"

    def test_a_short_reply_that_keeps_a_german_word_is_translated_again(self):
        self.assertEqual(self.mod.rejection(self.KEPT, self.EINTRAG, "en"), "kept-a-word: German")
        self.teach(self.EINTRAG, self.KEPT)
        self.table["strict:" + self.EINTRAG] = self.CLEAN
        self.save_table()
        self.say("kept", JOURNAL[0])
        self.assertEqual(self.send("kept", self.EINTRAG), self.CLEAN)
        self.assertEqual(len(self.requests()), 2)
        line = self.log()[-1]
        self.assertEqual((line["result"], line["failed_tries"]), ("corrected", ["kept-a-word: German"]))
        self.assertNotIn("fertig", " ".join(line["failed_tries"]))
        # The same the other way: a short German reply that keeps an English word.
        self.assertEqual(self.mod.rejection("Ich habe es gespeichert, und es ist done.",
                                            "I saved it, and it is done.", "de"), "kept-a-word: English")

    def test_a_second_answer_that_still_keeps_the_word_goes_out_as_it_is(self):
        self.teach(self.EINTRAG, self.KEPT)
        self.table["strict:" + self.EINTRAG] = self.KEPT
        self.save_table()
        self.say("kept2", JOURNAL[0])
        self.assertEqual(self.send("kept2", self.EINTRAG), self.KEPT)
        self.assertEqual(len(self.requests()), 2)  # one extra translation, no third
        line = self.log()[-1]
        self.assertEqual((line["result"], line["failed_tries"]), ("corrected", ["kept-a-word: German"]))
        self.assertEqual(self.mod.rejection(self.KEPT, self.EINTRAG, "en", kept_word=False), "")

    def test_loanwords_on_the_list_never_trigger_a_second_translation(self):
        draft = "Deine Login und API Tests sind durch."
        answer = "Your Login and API Tests passed."
        self.assertEqual(self.mod.rejection(answer, draft, "en"), "")
        for word in ("Login", "API", "Tests", "Update", "Telegram"):
            self.assertIn(word.lower(), self.mod.LOANWORDS)
            self.assertEqual(self.mod.rejection("I sent the %s for you, it is done." % word,
                                                "Ich habe das %s gesendet, es ist fertig." % word, "en"), "", word)
        self.teach(draft, answer)
        self.say("loan", JOURNAL[0])
        self.assertEqual(self.send("loan", draft), answer)
        self.assertEqual(len(self.requests()), 1)
        self.assertNotIn("failed_tries", self.log()[-1])

    def test_a_long_reply_with_one_german_word_follows_the_share_rule(self):
        draft = ("Alles klar, ich habe den Eintrag gespeichert und die Notizen für die Woche ergänzt. Die "
                 "Login-Seite ist fertig, die API-Doku ist in Arbeit, und die Tests schreibe ich morgen. "
                 "Woran merkst du, dass es fertig ist?")
        answer = ("Got it, I saved the entry and added the notes for this week. The login page is done, the "
                  "API docs are in progress, and I will write the tests tomorrow. How can you tell that it is fertig?")
        self.assertGreaterEqual(len(self.mod._words(answer)), self.mod.SHORT_WORDS)
        self.assertEqual(self.mod.rejection(answer, draft, "en"), "")
        self.teach(draft, answer)
        self.say("long", JOURNAL[0])
        self.assertEqual(self.send("long", draft), answer)
        self.assertEqual(len(self.requests()), 1)
        # Too many German words in a long answer are still mixed, as before.
        mixed = answer + " Und ich bin nicht sicher, ob du das auch so siehst, aber wir können es jetzt noch ändern."
        self.assertEqual(self.mod.rejection(mixed, draft, "en"), "mixed-languages: too many German words")

    def test_a_german_reply_to_a_german_message_is_unchanged(self):
        self.say("de", GERMAN_MESSAGE)
        self.assertEqual(self.send("de", self.EINTRAG), self.EINTRAG)
        self.assertEqual(self.requests(), [])
        self.assertEqual(self.log()[-1]["result"], "unchanged")

    def test_a_message_after_context_in_the_other_language_gets_a_reply_in_its_own(self):
        english_draft = "I saved that. What does done look like for you?"
        german_sent = "Ich habe das gespeichert. Woran merkst du, dass es fertig ist?"
        self.teach(DRAFT, SENT)
        self.teach(english_draft, german_sent)
        # English after German context: the model kept writing German.
        for message in (GERMAN_MESSAGE, "Ich habe die Tests fertig und schreibe jetzt die Notizen"):
            self.say("de-then-en", message)
            self.assertEqual(self.send("de-then-en", DRAFT), DRAFT)
        self.say("de-then-en", JOURNAL[0])
        self.assertEqual(self.send("de-then-en", DRAFT), SENT)
        # German after English context: the model kept writing English.
        for message in JOURNAL[:2]:
            self.say("en-then-de", message)
            self.assertEqual(self.send("en-then-de", english_draft), english_draft)
        self.say("en-then-de", GERMAN_MESSAGE)
        self.assertEqual(self.send("en-then-de", english_draft), german_sent)
        self.assertEqual(len(self.requests()), 2)

    def test_a_second_step_added_by_the_documented_call_runs_after_the_language_step(self):
        self.teach(DRAFT, SENT)
        seen = []

        def later(text, **hook):
            seen.append((text, hook.get("session_id")))
            return text + " (checked)"
        bus = sys.modules["godspeed_reply_steps_v1"]
        bus.__dict__.setdefault("STEPS", []).append(("later", later))  # the documented call, by hand
        self.say("x", JOURNAL[0])
        self.assertEqual(self.send("x", DRAFT), SENT + " (checked)")
        self.assertEqual(seen, [(SENT, "x")])
        # A step that raises is skipped, and the one after it still runs.
        bus.add_step("broken", lambda text, **hook: 1 / 0)
        bus.add_step("last", lambda text, **hook: text + "!")
        self.say("y", JOURNAL[1])
        self.assertEqual(self.send("y", DRAFT), SENT + " (checked)!")
        # Only one transformer is registered, whatever the steps are.
        self.assertEqual(len(self.hooks["transform_llm_output"]), 1)

    def test_the_bus_slot_the_addons_call_runs_the_same_steps_with_one_request(self):
        self.teach(DRAFT, SENT)
        bus = sys.modules["godspeed_progress_output_v1"]
        bus.append = lambda **kw: kw["response_text"] + "\n\nMEDIA:/tmp/p.png"
        self.say("z", JOURNAL[0])
        out = bus.voice_transform(response_text=DRAFT, session_id="z", platform="telegram")
        self.assertEqual(out, SENT + "\n\nMEDIA:/tmp/p.png")
        self.assertEqual(len(self.requests()), 1)

    def test_the_same_draft_gets_its_own_decision_for_each_message(self):
        self.teach(DRAFT, SENT)
        self.say("same", JOURNAL[0])
        self.assertEqual(self.send("same", DRAFT), SENT)
        self.say("same", GERMAN_MESSAGE)  # the same reply text, now to a German message
        self.assertEqual(self.send("same", DRAFT), DRAFT)

    def test_one_log_line_per_reply_says_what_was_sent(self):
        self.teach(DRAFT, SENT)
        self.say("l", JOURNAL[0])
        self.send("l", DRAFT)
        self.send("l", SENT)
        lines = self.log()
        self.assertEqual([e["result"] for e in lines], ["corrected", "unchanged"])
        self.assertEqual(lines[0]["sent"], SENT)
        self.assertEqual(lines[0]["session"], "l")


if __name__ == "__main__":
    unittest.main()
