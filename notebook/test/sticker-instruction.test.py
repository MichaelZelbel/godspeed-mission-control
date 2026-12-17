"""The one sentence the chat AI is given before a turn in Telegram when stickers are on (notebook/assistant-files/
godspeed-context): when a reply reports that a job the owner asked for is finished, end it with [[sticker:done]].
Not given with stickers off, outside Telegram, or where the sticker plugin is not loaded. Run with stand-ins for the
sticker plugin as Hermes loads it. Everything here is made up."""
import importlib.util
import os
import sys
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.join(HERE, "..", "assistant-files", "godspeed-context", "__init__.py")
SENTENCE = "[[sticker:done]]"


def load():
    spec = importlib.util.spec_from_file_location("godspeed_context_under_test", PLUGIN)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Stickers(types.ModuleType):
    NAME = "hermes-telegram-stickers"

    def __init__(self, platforms=("telegram",), tags=("done", "copy", "morning")):
        super().__init__("stickers_stand_in")
        self.platforms, self.known = set(platforms), {t: "x" for t in tags}
        self.strip_tags = lambda text: text

    def send_platforms(self):
        return self.platforms

    def tags(self):
        return self.known


class StickerSentence(unittest.TestCase):
    def setUp(self):
        os.environ.pop("GODSPEED_SCHEDULED_RUN", None)
        os.environ.pop("HERMES_HOME", None)
        self.context = load()

    def stickers(self, **kw):
        module = Stickers(**kw)
        sys.modules["stickers_stand_in"] = module
        self.addCleanup(sys.modules.pop, "stickers_stand_in", None)
        return module

    def told(self, platform="telegram"):
        answer = self.context.on_pre_llm_call(user_message="please finish the report", platform=platform, session_id="s")
        return (answer or {}).get("context", "")

    def test_given_once_on_a_telegram_turn_with_stickers_on(self):
        self.stickers()
        text = self.told()
        self.assertEqual(text.count(SENTENCE), 1)
        self.assertEqual(len([l for l in text.split("\n") if SENTENCE in l]), 1, "one short sentence on one line")
        self.assertIn("finished", text)
        self.assertLess(len(text), 200)

    def test_not_given_outside_telegram(self):
        self.stickers()
        for platform in ("cli", "cron", "discord", ""):
            with self.subTest(platform=platform):
                self.assertNotIn(SENTENCE, self.told(platform))

    def test_not_given_with_stickers_off(self):
        self.stickers(platforms=())            # platforms: none
        self.assertNotIn(SENTENCE, self.told())
        self.stickers(platforms=("discord",))  # not sent to Telegram
        self.assertNotIn(SENTENCE, self.told())

    def test_given_when_stickers_go_everywhere(self):
        self.stickers(platforms=("*",))
        self.assertIn(SENTENCE, self.told())

    def test_not_given_without_the_sticker_plugin_or_its_done_tag(self):
        self.assertNotIn(SENTENCE, self.told())
        self.stickers(tags=("copy", "morning"))
        self.assertNotIn(SENTENCE, self.told())

    def test_follows_the_setting_between_turns(self):
        module = self.stickers()
        self.assertIn(SENTENCE, self.told())
        module.platforms = set()
        self.assertNotIn(SENTENCE, self.told())
        module.platforms = {"telegram"}
        self.assertIn(SENTENCE, self.told())

    def test_a_plugin_that_fails_to_answer_gives_no_sentence_and_no_error(self):
        module = self.stickers()

        def broken():
            raise RuntimeError("config unreadable")
        module.send_platforms = broken
        self.assertNotIn(SENTENCE, self.told())

    def test_a_scheduled_run_is_not_told(self):
        self.stickers()
        os.environ["GODSPEED_SCHEDULED_RUN"] = "1"
        self.addCleanup(os.environ.pop, "GODSPEED_SCHEDULED_RUN", None)
        self.assertIsNone(self.context.on_pre_llm_call(user_message="x", platform="telegram", session_id="s"))

    def registered(self, loaded):
        """The plugin registered the way Hermes does: a context that says which plugins are loaded."""
        calls = []
        ctx = types.SimpleNamespace(register_hook=lambda *a: calls.append(a), has_plugin=lambda name: name in loaded)
        self.context.register(ctx)
        return ctx

    def test_a_plugin_module_that_hermes_has_not_loaded_gives_no_sentence(self):
        # A module stays in sys.modules after the plugin is disabled or unloaded.
        self.stickers()
        self.registered(loaded=("godspeed-context",))
        self.assertNotIn(SENTENCE, self.told())
        self.registered(loaded=("godspeed-context", "hermes-telegram-stickers"))
        self.assertIn(SENTENCE, self.told())

    def test_a_context_that_cannot_say_which_plugins_are_loaded_leaves_it_to_the_module(self):
        self.stickers()
        self.context.register(types.SimpleNamespace(register_hook=lambda *a: None))
        self.assertIn(SENTENCE, self.told())


if __name__ == "__main__":
    unittest.main()
