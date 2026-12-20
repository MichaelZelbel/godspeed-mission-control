"""Preload the notebook's configured cron provider before running Hermes's usual cron CLI."""
import os
import sys

sys.path.insert(0, sys.argv[1])
try:
    import hermes_bootstrap  # noqa: F401
except ImportError:
    pass

del sys.argv[1]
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

from hermes_cli.main import main

sys.exit(main())
