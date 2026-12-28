"""One tools-free request through the connected Hermes home's selected model.

Use Hermes' own credential resolver and protocol adapters, never its agent loop.
There is deliberately no auxiliary auto-discovery: unavailable selected credentials
must fail rather than engage another subscription or a paid fallback.

The one exception is the backup AI the person connected themselves (22 October 2026,
discussion #20): the first entry of Hermes' fallback chain (`fallback_providers`, which
Godspeed writes only when the person connects a backup). It is tried only when the
selected model failed, only for this request, and the answer says so ("backup": true).
The notebook's Settings check asks for one of the two by name ("route": "main" or
"backup"), a backup is tried before it is saved ("route": "backup" with an "entry"), and a
ChatGPT plan just signed in in Settings has its models tried ("route": "plan"); an add-on
can do none of this, since godspeed-model accepts no such field.

When Hermes itself does not load with the Python this runs on, the answer says so ("reason":
"runtime", with the missing module's name when one is missing) before anything is asked, so the
caller can try another Python of the same Hermes and the person hears the real cause.
"""
import contextlib
import io
import importlib.machinery
import json
import os
import re
from pathlib import Path
import sys


def selected(config):
    model = config.get("model") or {}
    if not isinstance(model, dict):
        raise ValueError("Choose a model connection in Godspeed first")
    provider, name = model.get("provider"), model.get("default")
    if not isinstance(provider, str) or not provider.strip() or provider == "auto":
        raise ValueError("Choose an explicit model provider in Godspeed first")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Choose a model in Godspeed first")
    return provider, name


def backup_entry(config):
    """The backup AI: the first usable entry of Hermes' fallback chain, or None.

    The same reading as Hermes' own (hermes_cli/fallback_config.py): `fallback_providers`
    first, then the older single `fallback_model`, entries without a provider and a model
    skipped."""
    for key in ("fallback_providers", "fallback_model"):
        raw = config.get(key)
        for entry in [raw] if isinstance(raw, dict) else raw if isinstance(raw, list) else []:
            if not isinstance(entry, dict):
                continue
            provider, model = str(entry.get("provider") or "").strip(), str(entry.get("model") or "").strip()
            if provider and model and provider != "auto":
                return {**entry, "provider": provider, "model": model}
    return None


def entry_key(entry):
    """The key the entry carries itself, else the one its key_env names, else None (the provider's
    own sign-in, such as a ChatGPT plan, is then found the usual way)."""
    inline = str(entry.get("api_key") or "").strip()
    if inline:
        return inline
    name = str(entry.get("key_env") or entry.get("api_key_env") or "").strip()
    return (os.environ.get(name) or "").strip() or None if name else None


def ask(payload, provider, model, *, resolve_runtime, resolve_client, expected_route=None, base_url=None, api_key=None):
    hints = {}
    if api_key:
        hints["explicit_api_key"] = api_key
    if base_url:
        hints["explicit_base_url"] = base_url
    runtime = resolve_runtime(requested=provider, target_model=model, **hints)
    expected, endpoint = expected_route(provider, base_url) if expected_route else (provider, None)
    effective = runtime.get("provider")
    if effective != expected or (endpoint and str(runtime.get("base_url", "")).rstrip("/") != endpoint.rstrip("/")):
        raise ValueError("The resolved connection does not match the model provider selected in Godspeed")
    # A named custom provider can normalize to 'custom'; it is still the exact
    # selected endpoint. The resolver is never called with 'auto'.
    client, resolved = resolve_client(
        provider, model=model, explicit_base_url=runtime.get("base_url"),
        explicit_api_key=runtime.get("api_key"), api_mode=runtime.get("api_mode"),
        main_runtime={**runtime, "model": model},
    )
    if client is None or resolved != model:
        raise ValueError("The selected Godspeed model connection is unavailable")
    response = client.chat.completions.create(
        model=model,
        messages=[{"role": "system", "content": payload["system"]},
                  {"role": "user", "content": payload["prompt"]}],
        max_tokens=payload["max_tokens"], timeout=payload["timeout_ms"] / 1000,
    )
    message = response.choices[0].message
    if getattr(message, "tool_calls", None):
        raise ValueError("The model returned a tool call instead of text")
    text = message.content
    if not isinstance(text, str) or not text.strip():
        raise ValueError("The connected model returned no text")
    return {"text": text, "provider": effective, "model": model}


PLAN = "openai-codex"


def plan_models():
    """The ChatGPT plan's models in the order Hermes offers them, as the server's Telegram setup tries
    them (godspeed-telegram-setup, codex_models): Hermes' default first, at most eight."""
    from hermes_cli.codex_models import DEFAULT_CODEX_MODELS
    from hermes_cli.models import get_default_model_for_provider
    first = get_default_model_for_provider(PLAN)
    return list(dict.fromkeys(m for m in [first] + list(DEFAULT_CODEX_MODELS) if m))[:8]


def request(payload, *, load_config, resolve_runtime, resolve_client, expected_route=None, models_of_plan=plan_models):
    config = load_config()
    route = payload.get("route")
    if route == "plan":
        # Settings' ChatGPT plan sign-in (core/plan-signin.mjs), for the main AI or the backup alike:
        # which of the plan's models answers, tried before anything is saved. Which ones a plan may
        # use differs; the first that answers wins.
        last = None
        for name in models_of_plan():
            try:
                return ask(payload, PLAN, name, resolve_runtime=resolve_runtime, resolve_client=resolve_client,
                           expected_route=expected_route)
            except Exception as error:
                last = error
        raise last or ValueError("The ChatGPT plan has no model to try")
    if route == "backup" and payload.get("entry"):
        trial = backup_entry({"fallback_providers": [payload.get("entry")]})
        if not trial:
            raise ValueError("Name the backup's provider and model")
        answer = ask(payload, trial["provider"], trial["model"], resolve_runtime=resolve_runtime,
                     resolve_client=resolve_client, expected_route=expected_route,
                     base_url=str(trial.get("base_url") or "").strip() or None, api_key=entry_key(trial))
        return {**answer, "backup": True}
    provider, model = selected(config)
    backup = backup_entry(config)
    if payload.get("describe"):
        described = {"configured": True, "provider": provider, "model": model}
        if backup:
            described["backup"] = {"provider": backup["provider"], "model": backup["model"]}
        return described
    # (Above: the Telegram backup chat and Settings test a backup before it is saved, "entry" with
    # route "backup", so a new one that does not answer never replaces one that does. It needs no
    # main AI, which a new installation may not have yet.)

    def through_backup():
        chosen = backup
        if not chosen:
            raise ValueError("No backup AI is connected")
        answer = ask(payload, chosen["provider"], chosen["model"], resolve_runtime=resolve_runtime,
                     resolve_client=resolve_client, expected_route=expected_route,
                     base_url=str(chosen.get("base_url") or "").strip() or None, api_key=entry_key(chosen))
        return {**answer, "backup": True}

    if route == "backup":
        return through_backup()
    main_url = (config.get("model") or {}).get("base_url")
    try:
        return ask(payload, provider, model, resolve_runtime=resolve_runtime, resolve_client=resolve_client,
                   expected_route=expected_route and (lambda name, _url: expected_route(name, main_url)))
    except Exception:
        if route == "main" or not backup:
            raise
    # The main one failed: the backup, once, for this request only.
    return through_backup()


def load_host_environment():
    try:
        from dotenv import load_dotenv
        load_dotenv(Path(os.environ["HERMES_HOME"]) / ".env", override=True)
    except ImportError:
        pass


class HermesNotLoaded(Exception):
    """Hermes itself did not load with this Python: its bootstrap or one of its modules failed,
    before any model was asked (26 October 2026). As root, a Hermes owned by another account had
    its launcher's Python refuse to finish Hermes' own update and then miss a module it needs; the
    add-on was told to check its usage allowance. `missing` names the module, nothing else."""

    def __init__(self, missing=None):
        super().__init__("Hermes did not load")
        self.missing = missing


def missing_module(error):
    """The name of the module whose absence stopped Hermes loading, from the error or what caused
    it, or None. Only a plain dotted name: it is all of the program's own words that leave here."""
    import re
    seen = set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        name = getattr(error, "name", None) if isinstance(error, ImportError) else None
        if isinstance(name, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.]{0,99}", name):
            return name
        error = error.__cause__ or error.__context__
    return None


def load_hermes():
    """Hermes' bootstrap and the parts of it the helper uses, or HermesNotLoaded. Nothing has been
    asked of any model yet, so the caller may try another Python of the same Hermes installation
    (core/addon-model.mjs); a failure after this point never is."""
    try:
        # Hermes' managed Python has no virtual environment. Its own bootstrap loads the
        # selected dependency generation from the source root named by the verified launcher.
        # A broken bootstrap fails this Python, never selects another account or provider.
        # Only the bootstrap of that source counts (PYTHONPATH, which core/addon-model.mjs sets to
        # it): Hermes 1.0's venv puts its own folder on the path of every Python it runs, and that
        # folder's bootstrap moves itself first, so another Hermes' modules would load instead.
        if importlib.machinery.PathFinder.find_spec("hermes_bootstrap", [entry for entry in os.environ.get("PYTHONPATH", "").split(os.pathsep) if entry]) is not None:
            with contextlib.redirect_stdout(io.StringIO()):
                import hermes_bootstrap  # noqa: F401
        load_host_environment()
        from hermes_cli.config import load_config_readonly
        from hermes_cli.runtime_provider import resolve_runtime_provider, _get_named_custom_provider, expand_direct_api_alias
        from agent.auxiliary_client import resolve_provider_client, _normalize_aux_provider
    except (Exception, SystemExit) as error:
        raise HermesNotLoaded(missing_module(error)) from None

    def expected_route(provider, base_url):
        named = _get_named_custom_provider(provider)
        if named:
            return "custom", named.get("base_url")
        return expand_direct_api_alias(_normalize_aux_provider(provider), base_url)
    return dict(load_config=load_config_readonly, resolve_runtime=resolve_runtime_provider,
                resolve_client=resolve_provider_client, expected_route=expected_route)


def main():
    # The caller controls only text and bounded budgets. Connection settings and
    # credentials come exclusively from the installation's verified Hermes home.
    payload = json.loads(sys.stdin.read(600001))
    hermes = load_hermes()
    # Runtime constructors can print diagnostics. Never mix them into the
    # protocol or preserve them alongside strangers' profiles.
    with contextlib.redirect_stdout(io.StringIO()):
        result = request(payload, **hermes)
    print(json.dumps(result))


# THE CAUSE OF AN HTTP ANSWER: the same table as answerCause in core/ai-outcome.mjs (JavaScript), kept
# small on purpose. test/fixtures/ai-answer-cases.json is the list both must agree on, and both tests
# read it. Status first, then the provider's own codes, then wording, and wording only on a 4xx.
_REFUSED_CODES = re.compile(r"^(?:invalid_api_key|authentication_error|invalid_authentication|unauthorized|unauthenticated|api_key_invalid|permission_denied_key)$", re.I)
_NO_CREDIT_CODES = re.compile(r"^(?:insufficient_quota|billing_error|insufficient_credits?|payment_required)$", re.I)
_NOT_FOUND_CODES = re.compile(r"^(?:model_not_found|not_found|not_found_error)$", re.I)
_TOO_LONG_CODES = re.compile(r"^(?:context_length_exceeded|string_above_max_length|request_too_large)$", re.I)
_KEY_WORDS = re.compile(r"invalid[ _-]?api[ _-]?key|incorrect api key|api[ _-]?key (?:is |was )?(?:not valid|invalid|missing|expired|revoked)|valid api key|invalid x-api-key|unauthori[sz]ed|authentication[ _](?:error|failed|required)|invalid (?:authentication|credentials)|invalid_authentication", re.I)
_NO_CREDIT_WORDS = re.compile(r"\bcredit balance is too low\b|insufficient[ _-]?(?:credits?|funds|balance|quota)|\bout of credits?\b|\bno credits? left\b|payment required", re.I)
_LIMIT_WORDS = re.compile(r"\breached your specified (?:workspace )?API usage limits?\b", re.I)
_MODEL_WORDS = re.compile(r"model.{0,80}(?:does not exist|not found|not supported|is not available|unknown)|unknown model|no such model|invalid model|model_not_found", re.I)
_TOO_LONG_WORDS = re.compile(r"context[ _]length|maximum context|too many tokens|prompt is too long|input is too long|request too large|payload too large|reduce the length", re.I)
_CODE_KEYS = ("code", "type", "status", "reason")


def answer_body(body):
    """The codes the provider named and all its words as one line, from any shape of body."""
    codes, words = [], []

    def walk(value, key, depth):
        if depth > 4 or value is None:
            return
        if isinstance(value, str):
            if key in _CODE_KEYS:
                codes.append(value[:500])
                if len(value) > 40:
                    words.append(value[:500])
            else:
                words.append(value[:500])
        elif isinstance(value, (list, tuple)):
            for item in list(value)[:8]:
                walk(item, key, depth + 1)
        elif isinstance(value, dict):
            for k, v in list(value.items())[:20]:
                walk(v, k, depth + 1)

    walk(body, "", 0)
    return codes, re.sub(r"\s+", " ", " ".join(words))[:1000]


def answer_cause(status, body):
    codes, said = answer_body(body)
    has = lambda pattern: any(pattern.search(code) for code in codes)
    status = int(status or 0)
    if status >= 500 or status == 408 or not 400 <= status < 500:
        return "unavailable"
    if status == 401 or has(_REFUSED_CODES) or _KEY_WORDS.search(said):
        return "refused"
    if status == 402 or has(_NO_CREDIT_CODES) or _NO_CREDIT_WORDS.search(said):
        return "no-credit"
    if status == 403:
        return "forbidden"
    if status == 429 or _LIMIT_WORDS.search(said):
        return "busy"
    if status == 404 or has(_NOT_FOUND_CODES) or _MODEL_WORDS.search(said):
        return "unknown-model"
    if status == 413 or has(_TOO_LONG_CODES) or _TOO_LONG_WORDS.search(said):
        return "too-long"
    return "rejected"


def reason(error):
    """Which everyday failure this was, as a fixed word, never the provider's own text (it can
    name accounts or carry a key's prefix): "runtime" (Hermes did not load), "limit", "sign-in",
    "no-credit", "rejected" or None."""
    if isinstance(error, HermesNotLoaded):
        return "runtime"
    text = "%s %s" % (type(error).__name__, error)
    status = getattr(error, "status_code", None)
    if not status:
        found = re.search(r"\b(?:HTTP\s*|Error code:?\s*|status(?:_code)?[=: ]\s*)([45]\d\d)\b", text, re.I)
        status = int(found.group(1)) if found else None
    body = getattr(error, "body", None)
    if body is None:
        body = text
    if status:
        cause = answer_cause(status, body)
        return {"refused": "sign-in", "forbidden": "sign-in", "no-credit": "no-credit", "busy": "limit",
                "unknown-model": "rejected", "too-long": "rejected", "rejected": "rejected"}.get(cause)
    # No status in sight: the exception's own name or words.
    if re.search(r"insufficient_quota|insufficient credits|credit balance is too low", text, re.I):
        return "no-credit"
    if re.search(r"rate.?limit|too many requests|usage limit|quota|\b429\b", text, re.I):
        return "limit"
    if re.search(r"authenticat|invalid.?api.?key|incorrect api key|unauthori[sz]ed|token expired|permission denied", text, re.I):
        return "sign-in"
    return None


def failure(error):
    """The one line the caller reads when there is no answer."""
    if isinstance(error, HermesNotLoaded):
        answer = {"error": "Godspeed could not load its AI program (Hermes) on this computer.", "reason": "runtime"}
        if error.missing:
            answer["missing"] = error.missing
        return answer
    return {"error": "The selected Godspeed model could not answer. Check its connection and usage allowance.",
            "reason": reason(error)}


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps(failure(error)))
        sys.exit(1)
