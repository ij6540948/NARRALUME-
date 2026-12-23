"""本机的视频引擎：从官方地址下锁定的版本、装好、起它自带的服务、用完关掉。两个引擎都走这里，差别全在配置里。"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable

import httpx
import psutil
import pynvml

OnEvent = Callable[[float | None, str], None]


class EngineError(RuntimeError):
    pass


def engines_root() -> Path:
    return Path(os.getenv("NARRALUME_ENGINES_DIR") or os.path.expandvars("%ProgramData%/Narralume/engines"))


class LocalEngine:
    def __init__(self, name: str, spec: dict[str, Any]) -> None:
        self.name, self.spec = spec["name"], spec
        self.dir = engines_root() / name
        self.url = f"http://127.0.0.1:{spec.get('port')}"
        self.proc: subprocess.Popen | None = None
        self.problem = ""  # 起不来的原因，显示在设置页；重装或重启后再试

    def python(self) -> Path | None:
        """装完才会留下 installed.json；版本换了就当没装，重装一遍即可。"""
        mark = self.dir / "installed.json"
        done = mark.is_file() and json.loads(mark.read_text(encoding="utf-8"))["revision"] == self.spec["source"]["revision"]
        return self.dir / self.spec["python"] if done else None

    def alive(self) -> bool:
        try:
            httpx.get(self.url, timeout=5)
            return True
        except httpx.TransportError:
            return False

    # —— 安装 ——
    def _run(self, cmd: list[str], path: str, on_event: OnEvent, stop: threading.Event) -> None:
        exe = shutil.which(cmd[0], path=path) or cmd[0]
        proc = subprocess.Popen([exe, *cmd[1:]], cwd=self.dir, env={**os.environ, "PATH": path, "PYTHONUTF8": "1", **{k: v.replace("{home}", str(self.dir)) for k, v in self.spec.get("env", {}).items()}}, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        done = threading.Event()

        def watch() -> None:
            while not done.wait(1):
                if stop.is_set():
                    self._end(proc.pid)
                    return

        threading.Thread(target=watch, daemon=True).start()
        last = ""
        for line in proc.stdout or []:
            if line.strip():
                last = line.strip()
                on_event(None, last[:200])
        code = proc.wait()
        done.set()
        if code:
            raise EngineError(f"{self.name}没有装完：{last[-400:]}")

    def _download(self, url: str, dest: Path, on_event: OnEvent, stop: threading.Event) -> None:
        """用系统自带的 curl 下载，断了接着下。"""
        about = httpx.head(url, follow_redirects=True, timeout=60).headers
        size = int(about.get("content-length") or 0)
        if about.get("accept-ranges") != "bytes":  # 这种地址不能接着下，上次剩的半截不能用
            dest.unlink(missing_ok=True)
        if size and dest.is_file() and dest.stat().st_size == size:
            return
        curl = Path(os.environ.get("SystemRoot", "")) / "System32" / "curl.exe"
        proc = subprocess.Popen([str(curl) if curl.is_file() else "curl", "-sSfL", "-C", "-", "--retry", "20", "--retry-all-errors", "--retry-delay", "5", "-o", str(dest), url], stdin=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        while proc.poll() is None:
            if stop.wait(2):
                self._end(proc.pid)
                raise EngineError("停下了，已经下好的部分留着，下次接着下")
            got = dest.stat().st_size if dest.is_file() else 0
            on_event(got / size if size else None, f"正在下载{self.name}（{got >> 20} MB）")
        if proc.returncode:
            raise EngineError(f"下载没有完成：{(proc.stderr.read() if proc.stderr else '')[-300:]}")

    def _fetch(self, source: dict[str, str], on_event: OnEvent, stop: threading.Event) -> Path:
        url = source["url"].format(**source)
        file = self.dir / f"download-{source['revision']}{Path(url).suffix}"
        self._download(url, file, on_event, stop)
        if source.get("sha256"):
            on_event(None, "正在核对下载的文件")
            with file.open("rb") as f:
                same = hashlib.file_digest(f, "sha256").hexdigest() == source["sha256"]
            if not same:
                file.unlink()
                raise EngineError("下载的文件和官方公布的校验值对不上，已经删掉，再装一次")
        return file

    def install(self, path: str, on_event: OnEvent, stop: threading.Event) -> None:
        """从官方地址下锁定的版本、核对、按它自己的步骤装。"""
        source = self.spec["source"]
        self.problem = ""
        if self.spec.get("cuda"):
            pynvml.nvmlInit()
            try:
                if pynvml.nvmlSystemGetCudaDriverVersion() < self.spec["cuda"] * 1000:
                    raise EngineError(f"显卡驱动太旧，{self.name}要支持 CUDA {self.spec['cuda']} 的驱动。到英伟达官网更新驱动后再装一次")
            finally:
                pynvml.nvmlShutdown()
        self.close()
        self.dir.mkdir(parents=True, exist_ok=True)
        files = {"archive": self._fetch(source, on_event, stop)} | {k: self._fetch(x, on_event, stop) for k, x in self.spec.get("parts", {}).items()}
        on_event(None, "正在解开")
        for cmd in self.spec["setup"]:
            self._run([os.path.expandvars(part).format(**files, dir=self.dir) for part in cmd], path, on_event, stop)
        if stop.is_set() or not (self.dir / self.spec["python"]).is_file():
            raise EngineError(f"{self.name}没有装完")
        for file in files.values():
            file.unlink()
        (self.dir / "installed.json").write_text(json.dumps({"revision": source["revision"]}), encoding="utf-8")

    # —— 开和关 ——
    @staticmethod
    def _end(pid: int) -> None:
        try:
            top = psutil.Process(pid)
            for p in [*top.children(recursive=True), top]:
                p.kill()
        except psutil.NoSuchProcess:
            pass

    def start(self, stop: threading.Event) -> None:
        if self.proc and self.proc.poll() is None:
            return
        exe = self.python()
        if exe is None:
            raise EngineError(f"这台电脑还没有装{self.name}")
        for p in psutil.process_iter(["pid", "exe"]):  # 上次没关干净留下的，先收掉，免得占着显存
            if p.info["exe"] and Path(p.info["exe"]) == exe:
                self._end(p.info["pid"])
        log = self.dir / "narralume.log"
        with log.open("w", encoding="utf-8") as out:
            self.proc = subprocess.Popen([str(exe), *self.spec["serve"]], cwd=self.dir, env={**os.environ, "PYTHONUTF8": "1"}, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT)
        while not stop.wait(2):
            if self.proc.poll() is not None:
                self.problem = f"{self.name}没有启动起来：{log.read_text(encoding='utf-8', errors='replace')[-600:]}"
                raise EngineError(self.problem)
            if self.alive():
                return

    def close(self) -> None:
        """关掉它的服务，显存和内存全部还回来。"""
        if self.proc:
            self._end(self.proc.pid)
            self.proc = None
