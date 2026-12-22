"""Windows/Desktop One-Click Entrypoint for NarralumeController.exe (PyInstaller + Velopack)."""
from __future__ import annotations

import os
import sys
import threading
import time
import webbrowser
from pathlib import Path

import uvicorn


def _resolve_bundled_static() -> str:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        cand = Path(sys._MEIPASS) / "static"
        if cand.is_dir():
            return str(cand)
    repo_dist = Path(__file__).resolve().parents[4] / "apps" / "web" / "dist"
    if repo_dist.is_dir():
        return str(repo_dist)
    return ""


def _init_velopack() -> None:
    try:
        import velopack  # type: ignore

        velopack.App().run()
    except Exception:
        pass


def main() -> None:
    _init_velopack()
    static_dir = os.getenv("NARRALUME_STATIC_DIR") or _resolve_bundled_static()
    if static_dir:
        os.environ["NARRALUME_STATIC_DIR"] = static_dir
    host = os.getenv("NARRALUME_HOST", "127.0.0.1")
    port = int(os.getenv("NARRALUME_PORT", "8000"))

    if os.getenv("NARRALUME_NO_BROWSER") != "1":
        def _open():
            time.sleep(1.5)
            webbrowser.open(f"http://{host}:{port}")

        threading.Thread(target=_open, daemon=True).start()

    from narralume_controller.main import app

    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
