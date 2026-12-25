"""Pytest session safety isolation: guarantees no test can ever bind to the user's live ~/.narralume/data/narralume.db."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

_PYTEST_ISO_ROOT = Path(tempfile.mkdtemp(prefix="narralume_pytest_session_"))
os.environ.setdefault("NARRALUME_TEST_MODE", "1")
if not os.getenv("NARRALUME_DATA_DIR"):
    os.environ["NARRALUME_DATA_DIR"] = str(_PYTEST_ISO_ROOT / "data")
if not os.getenv("NARRALUME_DB_URL"):
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{(_PYTEST_ISO_ROOT / 'data' / 'narralume_pytest.db').as_posix()}"
(_PYTEST_ISO_ROOT / "data").mkdir(parents=True, exist_ok=True)
