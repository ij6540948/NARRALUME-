"""跑上游 JS 脚本的程序：电脑上装了 Node.js 就用它，安装包里用随画布一起带的 bun。"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path


def script_runner() -> str:
    bundled = Path(sys.executable).parent / "canvas" / "bun.exe"
    found = os.getenv("NARRALUME_JS") or (str(bundled) if bundled.is_file() else shutil.which("node") or shutil.which("bun"))
    if not found:
        raise RuntimeError("主控电脑没有能跑方法库脚本的程序（Node.js 或 bun），请重新安装叙光主控")
    return found
