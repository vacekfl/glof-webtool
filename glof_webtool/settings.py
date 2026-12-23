"""Where the tool keeps the user's files, and the few settings it remembers.

The data folder is outside the program folder, so that a new version of the tool
never touches saved work. Default: `glof-webtool-data` in the home folder; another
place can be given with `python start.py --data FOLDER`. It contains

    outlines.sqlite    all saved outlines
    settings.json      Earth Engine project and the lake file that is open
    lakes/             copy of the lake file that is open
    cache/             image lists of the last 24 hours (safe to delete)
"""

import json
import os
import time
from pathlib import Path

DATA = Path(os.environ.get("GLOF_WEBTOOL_DATA") or Path.home() / "glof-webtool-data").resolve()
CACHE = DATA / "cache"
LAKES = DATA / "lakes"
SETTINGS_FILE = DATA / "settings.json"
CACHE_HOURS = 24


def is_fresh(file):
    return file.exists() and time.time() - file.stat().st_mtime < CACHE_HOURS * 3600


def prepare():
    """Create the data folders and remove image lists that have expired."""
    for folder in (DATA, CACHE, LAKES):
        folder.mkdir(parents=True, exist_ok=True)
    for file in CACHE.glob("*.json*"):
        if not is_fresh(file):
            file.unlink(missing_ok=True)


def write_text_safely(path, text):
    """Write to a temporary file first, so a crash never leaves half a file."""
    temporary = path.with_name(f"{path.name}.{time.time_ns()}")
    temporary.write_text(text, encoding="utf-8")
    try:
        os.replace(temporary, path)
    except PermissionError:      # Windows: the file is being read right now
        time.sleep(0.2)
        os.replace(temporary, path)


def load():
    try:
        return json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save(**changes):
    """Update some settings; a value of None removes the setting."""
    settings = {k: v for k, v in {**load(), **changes}.items() if v is not None}
    write_text_safely(SETTINGS_FILE, json.dumps(settings, indent=2))
    return settings
