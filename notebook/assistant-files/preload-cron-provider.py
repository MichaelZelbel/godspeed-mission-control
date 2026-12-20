"""Preload the notebook's configured cron provider before running Hermes's usual cron CLI."""
import os
import sys

source, original = sys.argv[1:3]
cron_args = sys.argv[3:]
original_env = os.environ.copy()
sys.path.insert(0, source)
try:
    try:
        import hermes_bootstrap  # noqa: F401
    except ModuleNotFoundError as error:
        if error.name != "hermes_bootstrap":
            raise
    sys.argv[1:] = cron_args
    from hermes_cli.main import main
except (Exception, SystemExit) as error:
    if getattr(error, "relaunched", False):
        raise  # The managed child has already run the command.
    # The optional launcher could not import Hermes. Use the original executable once,
    # before any cron command has run in this process.
    if os.name == "nt":
        from subprocess import call
        sys.exit(call([original, *cron_args], env=original_env))
    os.execve(original, [original, *cron_args], original_env)

try:
    os.environ["GODSPEED_CRON_RECEIPTS_ONLY"] = "1"
    from cron.scheduler_provider import effective_cron_scheduler
    from hermes_cli.config import cfg_get, load_config
    if cfg_get(load_config(), "cron", "provider", default="") == "godspeed_notebook":
        effective_cron_scheduler()
except Exception:
    # A missing receipt hook affects only the optional sticker; use the ordinary Hermes command.
    pass
finally:
    os.environ.pop("GODSPEED_CRON_RECEIPTS_ONLY", None)

sys.exit(main())
