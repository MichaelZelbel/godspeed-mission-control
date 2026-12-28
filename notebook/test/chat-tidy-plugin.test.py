"""godspeed-chat-tidy: the plugin command against a fake gateway runner."""
import dataclasses
import importlib.util
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import time
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
FILE = os.path.join(HERE, "..", "assistant-files", "godspeed-chat-tidy", "__init__.py")
KEY = "agent:main:telegram:dm:4242"
LOADED = []


class Platform:
    def __init__(self, value):
        self.value = value


class Entry:
    def __init__(self, session_id, platform="telegram"):
        self.session_id, self.origin = session_id, types.SimpleNamespace(platform=Platform(platform))


class Store:
    def __init__(self, entries):
        self.entries = entries

    def lookup_by_session_key(self, key):
        return self.entries.get(key)


class Runner:
    def __init__(self, entries, running=(), moves_to=None):
        self.session_store, self._running_agents, self.events = Store(entries), {k: object() for k in running}, []
        self.moves_to = moves_to

    async def _handle_compress_command(self, event):
        self.events.append(event)
        if self.moves_to:
            self.session_store.entries[KEY] = Entry(self.moves_to)
        return "compressed"


def load(runner):
    run_api = types.ModuleType("gateway.run_api")
    run_api._ACTIVE_RUNNER = runner
    event = types.ModuleType("gateway.platforms.event")
    event.MessageEvent = lambda text, source: types.SimpleNamespace(text=text, source=source)
    for name, module in (("gateway", types.ModuleType("gateway")), ("gateway.run_api", run_api),
                         ("gateway.platforms", types.ModuleType("gateway.platforms")),
                         ("gateway.platforms.event", event)):
        sys.modules[name] = module
    spec = importlib.util.spec_from_file_location("godspeed_chat_tidy_under_test", FILE)
    plugin = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(plugin)
    LOADED.append(plugin)
    return plugin


class Ctx:
    def __init__(self):
        self.registered = []

    def register_command(self, name, handler, **kwargs):
        self.registered.append((name, handler))


ROUTINES = os.path.join(HERE, "..", "core", "routine-scripts", "godspeed_routines.py")


class ChatTidy(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="chat-tidy-plugin-")
        os.environ["HERMES_HOME"] = self.home
        self.owner_routes(KEY)

    def tearDown(self):
        # A registered plugin's thread runs on: without a runner it answers nothing of the next test.
        for plugin in LOADED:
            plugin._runner = lambda: None
        LOADED.clear()
        shutil.rmtree(self.home)

    def owner_routes(self, *keys, home=None, scope=None):
        home = home or self.home
        database = sqlite3.connect(os.path.join(home, "state.db"))
        database.execute("create table gateway_routing(scope text, session_key text, entry_json text)")
        scope = scope or os.path.join(home, "sessions")
        database.executemany("insert into gateway_routing values (?, ?, ?)",
                             [(scope, key, "{}") for key in keys])
        database.commit()
        database.close()

    def test_a_group_route_is_refused(self):
        group = "agent:main:telegram:group:8"
        runner = Runner({group: Entry("group-1")})
        self.assertTrue(load(runner).tidy(group + " group-1").startswith("refused:"))
        self.assertEqual(runner.events, [])

    def test_the_routine_and_the_plugin_agree_on_the_request_the_route_and_the_answers(self):
        source = open(ROUTINES, encoding="utf-8").read()
        plugin = load(Runner({KEY: Entry("chat-1")}))
        ctx = Ctx()
        plugin.register(ctx)
        self.assertEqual([name for name, _ in ctx.registered], [plugin.COMMAND])
        self.assertIn('CHAT_TIDY_REQUESTS = "%s"' % os.path.basename(plugin._requests()), source)
        fields = ", ".join('"%s": %s' % (field.name, field.name) for field in dataclasses.fields(plugin.TidyRequest))
        self.assertIn("json.dump({%s}, handle)" % fields, source)
        self.assertIn('CHAT_KEY = re.compile(r"%s")' % plugin.CHAT_KEY, source)
        # the routine reads the first line: "ok:" tidied, "refused:" logged, anything else fails
        self.assertIn('line.startswith("refused:")', source)
        self.assertIn('line.startswith("ok:")', source)
        handler = ctx.registered[0][1]
        self.assertTrue(handler(KEY + " chat-1").startswith("ok:"))
        self.assertTrue(handler(KEY + " other").startswith("refused:"))


    def test_the_origin_exclusions_and_the_key_pattern_name_the_same_platforms(self):
        plugin = load(Runner({}))
        encoded = re.search(r"\(\?!\(\?:([^)]+)\):\)", plugin.CHAT_KEY).group(1).split("|")
        self.assertEqual(sorted(plugin.NOT_A_CHAT_APP), sorted(encoded))
        self.assertEqual(len(plugin.NOT_A_CHAT_APP), 6)
        for name in plugin.NOT_A_CHAT_APP:
            self.assertFalse(re.match(plugin.CHAT_KEY, "agent:main:%s:dm:1" % name), name)

    def test_a_route_to_another_session_is_refused(self):
        runner = Runner({KEY: Entry("someone-else")})
        self.assertTrue(load(runner).tidy(KEY + " chat-1").startswith("refused:"))
        self.assertEqual(runner.events, [])

    def test_a_second_private_chat_is_refused_even_when_its_route_matches(self):
        other = "agent:main:telegram:dm:999"
        os.remove(os.path.join(self.home, "state.db"))
        self.owner_routes(KEY, other)
        runner = Runner({KEY: Entry("chat-1"), other: Entry("other-chat")})
        self.assertTrue(load(runner).tidy(other + " other-chat").startswith("refused:"))
        self.assertEqual(runner.events, [])

    def test_a_private_chat_from_another_hermes_home_is_refused(self):
        os.remove(os.path.join(self.home, "state.db"))
        self.owner_routes(KEY, scope="/another-profile/sessions")
        runner = Runner({KEY: Entry("chat-1")})
        self.assertTrue(load(runner).tidy(KEY + " chat-1").startswith("refused:"))
        self.assertEqual(runner.events, [])

    def test_a_relative_hermes_home_compresses_the_matching_chat(self):
        absolute_home = tempfile.mkdtemp(prefix="chat-tidy-relative-", dir=os.getcwd())
        relative_home = os.path.relpath(absolute_home)
        try:
            self.owner_routes(KEY, home=relative_home)
            os.environ["HERMES_HOME"] = relative_home
            runner = Runner({KEY: Entry("chat-1")})
            self.assertEqual(load(runner).tidy(KEY + " chat-1"), "ok: chat-1")
            self.assertEqual(len(runner.events), 1)
        finally:
            os.environ["HERMES_HOME"] = self.home
            shutil.rmtree(absolute_home)

    def test_a_non_chat_app_origin_is_refused(self):
        runner = Runner({KEY: Entry("chat-1", "local")})
        self.assertTrue(load(runner).tidy(KEY + " chat-1").startswith("refused:"))
        self.assertEqual(runner.events, [])

    def test_a_running_turn_is_refused(self):
        runner = Runner({KEY: Entry("chat-1")}, running=[KEY])
        self.assertTrue(load(runner).tidy(KEY + " chat-1").startswith("refused:"))
        self.assertEqual(runner.events, [])

    def test_a_missing_runner_is_refused(self):
        self.assertTrue(load(None).tidy(KEY + " chat-1").startswith("refused: only the assistant's running gateway"))

    def ask(self, plugin, text, wait=5):
        os.makedirs(plugin._requests(), exist_ok=True)
        with open(os.path.join(plugin._requests(), "one.json"), "w", encoding="utf-8") as handle:
            handle.write(text)
        answer, end = os.path.join(plugin._requests(), "one.out"), time.time() + wait
        while not os.path.exists(answer) and time.time() < end:
            time.sleep(0.02)
        return open(answer, encoding="utf-8").read() if os.path.exists(answer) else None

    def test_registration_alone_answers_a_request_left_in_the_folder(self):
        runner = Runner({KEY: Entry("chat-1")})
        gateway = load(runner)
        gateway._runner, gateway.POLL = (lambda: runner), 0.05
        gateway.register(Ctx())
        self.assertEqual(self.ask(gateway, json.dumps({"key": KEY, "session_id": "chat-1"})), "ok: chat-1")
        self.assertEqual([event.text for event in runner.events], ["/compress"])

    def test_a_request_nobody_can_read_is_refused(self):
        runner = Runner({KEY: Entry("chat-1")})
        gateway = load(runner)
        gateway._runner, gateway.POLL = (lambda: runner), 0.05
        gateway.register(Ctx())
        self.assertTrue(self.ask(gateway, "no request").startswith("refused: the request could not be read"))
        self.assertEqual(runner.events, [])

    def test_a_process_that_is_not_the_gateway_leaves_a_request_alone(self):
        plugin = load(None)
        plugin._runner, plugin.POLL = (lambda: None), 0.05
        plugin.register(Ctx())
        self.assertIsNone(self.ask(plugin, json.dumps({"key": KEY, "session_id": "chat-1"}), wait=0.4))
        self.assertEqual(os.listdir(plugin._requests()), ["one.json"])

    def test_an_unknown_key_and_bad_arguments_are_refused(self):
        plugin = load(Runner({}))
        self.assertTrue(plugin.tidy(KEY + " chat-1").startswith("refused:"))
        self.assertTrue(plugin.tidy("only-one").startswith("refused:"))

    def test_a_route_that_moved_during_the_summary_is_refused(self):
        runner = Runner({KEY: Entry("chat-1")}, moves_to="chat-2")
        self.assertEqual(load(runner).tidy(KEY + " chat-1"), "refused: route moved")
        self.assertEqual(len(runner.events), 1)

    def test_the_match_compresses_once_and_names_the_session(self):
        runner = Runner({KEY: Entry("chat-1")})
        self.assertEqual(load(runner).tidy(KEY + " chat-1"), "ok: chat-1")
        self.assertEqual(len(runner.events), 1)
        self.assertEqual(runner.events[0].text, "/compress")


if __name__ == "__main__":
    unittest.main()
