"""本机的视频引擎：从官方地址下锁定的版本、装好、起它自带的服务、用完关掉。两个引擎都走这里，差别全在配置里。"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import psutil
import pynvml

from .gpu_discovery import config_path
from .model_trust import is_offline_mode, offline_env

OnEvent = Callable[[float | None, str], None]


class EngineError(RuntimeError):
    pass


def engines_root() -> Path:
    return Path(os.getenv("NARRALUME_ENGINES_DIR") or os.path.expandvars("%ProgramData%/Narralume/engines"))


def _read_git_commit(node_dir: Path) -> str:
    head = node_dir / ".git" / "HEAD"
    if not head.is_file():
        return ""
    text = head.read_text(encoding="utf-8", errors="ignore").strip()
    if text.startswith("ref:"):
        ref_file = node_dir / ".git" / text.split(":", 1)[1].strip()
        return ref_file.read_text(encoding="utf-8", errors="ignore").strip() if ref_file.is_file() else ""
    return text


def verify_custom_nodes(comfy_root: Path, lock_path: Path | None = None) -> dict[str, Any]:
    """Enforce custom_nodes_lock.json whitelist and quarantine unapproved/drifted ComfyUI custom nodes (A27-03)."""
    lock_file = lock_path or config_path("custom_nodes_lock.json")
    nodes_dir = comfy_root / "custom_nodes"
    if not lock_file.is_file() or not nodes_dir.is_dir():
        return {"checked": False, "approved": [], "quarantined": []}
    lock_doc = json.loads(lock_file.read_text(encoding="utf-8"))
    raw_nodes = lock_doc.get("nodes") if isinstance(lock_doc, dict) else lock_doc
    allowed: dict[str, dict[str, Any]] = {}
    if isinstance(raw_nodes, dict):
        allowed = {k: v for k, v in raw_nodes.items() if isinstance(v, dict) and v.get("enabled", True)}
    elif isinstance(raw_nodes, list):
        allowed = {str(n["name"]): n for n in raw_nodes if isinstance(n, dict) and n.get("name") and n.get("enabled", True)}

    quarantine = comfy_root / "custom_nodes_quarantine"
    approved, quarantined = [], []
    for child in sorted(nodes_dir.iterdir()):
        if not child.is_dir() or child.name.startswith(".") or child.name == "__pycache__":
            continue
        spec = allowed.get(child.name)
        reason = ""
        if spec is None:
            reason = "not_in_whitelist"
        elif expected_commit := str(spec.get("commit") or "").strip():
            actual_commit = _read_git_commit(child)
            if actual_commit and not actual_commit.startswith(expected_commit):
                reason = f"commit_mismatch:{actual_commit[:12]}"
        if reason:
            quarantine.mkdir(parents=True, exist_ok=True)
            dest = quarantine / child.name
            if dest.exists():
                shutil.rmtree(dest)
            shutil.move(str(child), str(dest))
            quarantined.append({"name": child.name, "reason": reason, "quarantined_to": str(dest)})
        else:
            approved.append(child.name)
    return {"checked": True, "approved": approved, "quarantined": quarantined}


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
        env = offline_env({**os.environ, "PATH": path, "PYTHONUTF8": "1", **{k: v.replace("{home}", str(self.dir)) for k, v in self.spec.get("env", {}).items()}})
        proc = subprocess.Popen([exe, *cmd[1:]], cwd=self.dir, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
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

    @staticmethod
    def _locate_aria2c() -> str | None:
        exe = "aria2c.exe" if os.name == "nt" else "aria2c"
        repo_cand = Path(__file__).resolve().parents[3] / "runtime" / "aria2" / exe
        if repo_cand.is_file():
            return str(repo_cand)
        return shutil.which("aria2c")

    def _download(self, url: str, dest: Path, on_event: OnEvent, stop: threading.Event) -> None:
        """优先调用已锁定 aria2c 多线程断点续传下载；未装 aria2c 时回退 httpx 流式下载。"""
        if is_offline_mode():
            raise EngineError("offline_mode_enabled: 离线模式下禁止外网下载引擎，请使用离线安装包")
        about = httpx.head(url, follow_redirects=True, timeout=60).headers
        size = int(about.get("content-length") or 0)
        resumable = about.get("accept-ranges") == "bytes"
        if not resumable:
            dest.unlink(missing_ok=True)
        if size and dest.is_file() and dest.stat().st_size == size:
            return
        dest.parent.mkdir(parents=True, exist_ok=True)
        if aria2c := self._locate_aria2c():
            cmd = [aria2c, "--continue=true", "--allow-overwrite=true", "--auto-file-renaming=false", "-x", "8", "-s", "8", "-k", "1M", "-d", str(dest.parent), "-o", dest.name, url]
            proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stderr=subprocess.PIPE, stdout=subprocess.DEVNULL, text=True)
            while proc.poll() is None:
                if stop.wait(2):
                    self._end(proc.pid)
                    raise EngineError("停下了，已经下好的部分留着，下次接着下")
                got = dest.stat().st_size if dest.is_file() else 0
                on_event(got / size if size else None, f"正在通过 aria2c 下载{self.name}（{got >> 20} MB）")
            if proc.returncode:
                raise EngineError(f"aria2c 下载没有完成：{(proc.stderr.read() if proc.stderr else '')[-300:]}")
            return
        existing = dest.stat().st_size if (resumable and dest.is_file()) else 0
        headers = {"Range": f"bytes={existing}-"} if existing > 0 else {}
        with httpx.stream("GET", url, headers=headers, follow_redirects=True, timeout=60) as r:
            if existing > 0 and r.status_code != 206:
                existing = 0
            r.raise_for_status()
            mode = "ab" if existing > 0 else "wb"
            got = existing
            with dest.open(mode) as fh:
                for chunk in r.iter_bytes(chunk_size=1024 * 1024):
                    if stop.is_set():
                        raise EngineError("停下了，已经下好的部分留着，下次接着下")
                    fh.write(chunk)
                    got += len(chunk)
                    on_event(got / size if size else None, f"正在下载{self.name}（{got >> 20} MB）")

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
        serve_args = list(self.spec["serve"])
        comfy_root = self.dir / "ComfyUI_windows_portable" / "ComfyUI"
        if self.spec.get("upstream") == "ComfyUI":
            verify_custom_nodes(comfy_root)
            extra_yaml = Path(os.getenv("NARRALUME_EXTRA_MODEL_PATHS") or (self.dir / "extra_model_paths.yaml"))
            if extra_yaml.is_file() and "--extra-model-paths-config" not in serve_args:
                serve_args.extend(["--extra-model-paths-config", str(extra_yaml)])
        env = offline_env({**os.environ, "PYTHONUTF8": "1"})
        if self.spec.get("upstream") == "WanGP" and (models_dir := os.getenv("NARRALUME_MODELS_DIR")):
            env["WANGP_MODELS_DIR"] = models_dir
        log = self.dir / "narralume.log"
        with log.open("w", encoding="utf-8") as out:
            self.proc = subprocess.Popen([str(exe), *serve_args], cwd=self.dir, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT)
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
