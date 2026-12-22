"""Generate the execution SQL fixture using the pinned Hermes ledger writer."""
from datetime import datetime
import json
from pathlib import Path
import sqlite3
import sys
import types
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.request import urlopen
from uuid import UUID

def supply(name, **attributes):
    module = types.ModuleType(name)
    module.__dict__.update(attributes)
    sys.modules[name] = module

scenarios = Path(__file__).resolve().parent
commit = json.loads((scenarios.parent / 'notebook/core/hermes-tested.json').read_text())['commit']
fixture = scenarios / 'hermes-update-rollback-executions.sql'
source = f'https://raw.githubusercontent.com/NousResearch/hermes-agent/{commit}'
with TemporaryDirectory() as directory:
    home = Path(directory) / 'home'
    for name in ('cron/executions.py', 'cron/constants.py', 'cron/occurrences.py', 'hermes_cli/sqlite_util.py'):
        target = Path(directory) / name
        target.parent.mkdir(exist_ok=True)
        with urlopen(f'{source}/{name}', timeout=30) as response:
            target.write_bytes(response.read())
    sys.path.insert(0, directory)
    clock = datetime.fromisoformat('2026-11-06T05:14:00.123456+01:00')

    supply('hermes_constants', get_hermes_home=lambda: home)
    supply('hermes_time', now=lambda: clock)
    supply('cron.jobs', _ensure_cron_dir=lambda folder: folder.mkdir(parents=True, exist_ok=True))
    supply('hermes_cli.observability.shared_metrics_gateway', record_cron_finish=lambda *_: None)

    supply("sqlite_support", apply_wal_with_fallback=lambda conn, **_: conn.execute("PRAGMA journal_mode=WAL"))
    supply("gateway.status", get_process_start_time=lambda _: None)
    from cron import executions as writer
    writer._PROCESS_ID = 'fixture'
    with patch.object(writer.os, 'getpid', return_value=1), patch.object(writer.uuid, 'uuid4', side_effect=[UUID(int=i) for i in range(1, 5)]):
        writer.create_execution('claimed-job', source='scheduler')
        running = writer.create_execution('running-job', source='scheduler')
        writer.mark_execution_running(running['id'])
        completed = writer.create_execution('completed-job', source='scheduler')
        writer.finish_execution(completed['id'], success=True)
        clock = datetime.fromisoformat('2026-11-06T00:15:00+00:00')
        expired = writer.create_execution('expired-job', source='scheduler')
        clock = datetime.fromisoformat('2026-11-06T04:14:00+00:00')
        writer.mark_execution_running(expired['id'])
    with sqlite3.connect(home / 'cron/executions.db') as db:
        fixture.write_text(
            f'-- SQLite dump from Hermes cron/executions.py at {commit}.\n'
            '-- Rows were produced by create_execution, mark_execution_running and finish_execution.\n'
            + '\n'.join(db.iterdump()) + '\n',
            encoding='utf-8',
        )
