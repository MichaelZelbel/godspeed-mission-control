"""Free, local Hermes dictation. Audio never goes to a cloud provider."""
import json
import importlib.util
import os
from pathlib import Path
import sys

home = Path(os.environ['HERMES_HOME'])
sys.path.insert(0, str(home.parent / 'stt-deps'))
os.environ['HF_HOME'] = str(home / 'stt-cache')
# Hermes 0.22's launcher bootstraps the environment that exposes its installed
# packages. Dictation starts an absolute helper, so its current working directory
# is not on Python's import path. Put the resolved Hermes source there first, just
# as the launcher does, then bootstrap before importing its transcription tools.
sys.path.insert(0, sys.argv[1])
if importlib.util.find_spec('hermes_bootstrap') is not None:
    import hermes_bootstrap  # noqa: F401
# Hermes moved its transcription code to speech.transcription.transcriber (0.23 and 1.0 have it only there; the old
# name tools.transcription_tools works only through a compatibility finder), so ask the new place first.
try:
    from speech.transcription.transcriber import transcribe_audio_local_fallback
except ImportError:
    from tools.transcription_tools import transcribe_audio_local_fallback

try:
    result = transcribe_audio_local_fallback(sys.argv[2], model='base')
    print(json.dumps({'text': result.get('transcript', '').strip(), 'ok': bool(result.get('success'))}))
except Exception:
    print(json.dumps({'ok': False, 'text': ''}))
